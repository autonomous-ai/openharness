import { randomBytes } from 'node:crypto'
import { request, type IncomingMessage, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi, type MockInstance } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { startHookServer, type HookServerHandlers, type HookServerOptions, chooseHookAgent, clientEnvPane, HOOK_QUESTION_BOUNDS, hookFacts, hookFiredAt, knownTranscriptFor } from './hookServer.js'
import { registry, type RegisteredSession } from './lib/registry.js'
import { env } from './config/env.js'
import { readHookCredential } from './lib/hookAuth.js'
import { ENGINES } from './engines/types.js'
import { engineHooks } from './engines/hooks.js'
import { pipeRequest } from './lib/windows/pipeClient.js'
import type { DoorRequest } from './core/serviceRoutes.js'
import { createDeviceHookCalls } from './core/deviceHookCalls.js'
import { parseObservedHook } from './core/observedHook.js'

/** This host as Windows, when a test says so: a hook's `\\?\` path is made plain on Windows only (#6111). */
const host = vi.hoisted(() => ({ win32: false }))
vi.mock('./engines/kit/windowsFiles.js', async (real) => {
  const actual = await real<typeof import('./engines/kit/windowsFiles.js')>()
  return { ...actual, hostPlatform: () => host.win32 ? 'win32' : actual.hostPlatform() }
})

// The e2e harness's own reader, so this spec sees the daemon's output as the harness does (testing/daemonListeningPort.spec.ts).
const { listeningPort } = await import('../e2e/harness/daemon.js' as string) as { listeningPort: (output: string) => number | null }

let server: Server | null = null

/** The fetch a test's calls go through: this OS user's process, so over the loopback port it shows the daemon's
 *  local credential (lib/localCredential.ts) — unless the test names its own `x-harness-local`. */
const realFetch = globalThis.fetch
function credentialedFetch(base: string, credential: string): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!url.startsWith(base)) return realFetch(input, init)
    const headers = new Headers(init?.headers)
    if (!headers.has('x-harness-local')) headers.set('x-harness-local', credential)
    return realFetch(input, { ...init, headers })
  })
}

afterEach(async () => {
  vi.restoreAllMocks()
  if (!server) return
  await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = null
})

async function start(overrides: Partial<HookServerHandlers> = {}, options: HookServerOptions = {}) {
  const handlers: HookServerHandlers = {
    onRegistered: vi.fn(),
    onSessionEnd: vi.fn(),
    ...overrides,
  }
  // Who is calling answered at once: the real lookup (lsof, lib/peerAccount.ts) takes a second or more on a busy Mac and
  // answers 503 past LSOF_MS, and a test of many requests waited it out each time (#6071). A test of the lookup passes its own.
  const started = await startHookServer(0, handlers, { peerAccount: async () => true, ...options })
  server = started.server
  const credential = readHookCredential(env.ADAPTER_DATA_DIR)
  if (!credential) throw new Error('hook credential was not created')
  credentialedFetch(`http://127.0.0.1:${started.port}`, credential)
  return {
    handlers,
    base: `http://127.0.0.1:${started.port}`,
    headers: { 'content-type': 'application/json', 'x-harness-hook-token': credential },
  }
}

/** Resolves at the first call of `spy` that `match` takes, counting the calls before: what a route does after its answer is
 *  waited for as it happens, not for vi.waitFor's second, which a busy Mac can pass (#6071). Set before the request; the
 *  spy goes on doing what it did. */
function called<A extends any[], R>(spy: MockInstance<(...args: A) => R>, match: (...args: A) => boolean = () => true, times = 1): Promise<void> {
  const before = spy.getMockImplementation()
  let seen = spy.mock.calls.filter((args) => match(...args)).length
  return new Promise((resolve) => {
    if (seen >= times) { resolve(); return }
    spy.mockImplementation((...args: A) => {
      if (match(...args) && ++seen >= times) resolve()
      return before?.(...args) as R
    })
  })
}

/** Who is calling, answered only once the test lets it go: on a busy Mac the real lookup (lsof, lib/peerAccount.ts)
 *  takes a second or more, longer than any fixed budget a test could wait for its handler (#5971). */
function slowPeer() {
  let release!: () => void
  const answered = new Promise<boolean>((resolve) => { release = () => resolve(true) })
  return { peerAccount: () => answered, release }
}

/** The session bound to the pane its hook ran in: the process the hook resolves to is its agent's. */
function bound() {
  const agent = { engine: 'claude', sessionId: 'real-session', agentId: 'agent-1', runtimes: [], processIdentity: null } as unknown as RegisteredSession
  vi.spyOn(registry, 'bySession').mockReturnValue(agent)
  vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
  return vi.fn(async () => agent)
}

describe('process-owned hook server', () => {

  it('honors engine admission before registering or announcing a prompt, including a failed check', async () => {
    const admit = vi.spyOn(engineHooks.codex, 'admit')
      .mockReturnValueOnce({ accepted: false, reason: 'codex_subagent' })
      .mockImplementation(() => { throw new Error('rollout unavailable') })
    const agent = { engine: 'codex', agentId: 'parent', runtimes: [{ backend: 'tmux', paneId: '%41' }], primaryRuntimeKey: 'tmux\u0000%41', processIdentity: { pid: 4242, startMarker: 'fixture', executable: '<codex>' } } as RegisteredSession
    const byAgent = vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    try {
      const { handlers, base, headers } = await start({ resolveHookAgent: async () => agent })
      for (const reason of ['codex_subagent', 'engine_hook_failed']) {
        const response = await fetch(`${base}/api/hook/session-start`, {
          method: 'POST', headers,
          body: JSON.stringify({ engine: 'codex', tmuxPane: '%41', sessionId: 'child', hookEvent: 'UserPromptSubmit' }),
        })
        expect(await response.json()).toEqual(reason === 'engine_hook_failed' ? { pending: true } : { ignored: true, reason })
      }
      expect(handlers.onRegistered).not.toHaveBeenCalled()
    } finally { admit.mockRestore(); byAgent.mockRestore() }
  })

  it('keeps both hints of a mixed tmux and pty host array', async () => {
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent })
    const runtimeHints = [{ backend: 'tmux', paneId: '%5' }, { backend: 'ptyhost', instance: 'p2', paneId: '%1003' }]
    await fetch(`${base}/api/hook/session-start`, { method: 'POST', headers,
      body: JSON.stringify({ engine: 'claude', sessionId: 'session-1', runtimeHints, callerPid: 4242 }) })
    expect(resolveHookAgent).toHaveBeenCalledWith(expect.objectContaining({ runtimeHints }))
  })

  it('holds a hook whose pty host pane is another host instance\'s pane with the same id', async () => {
    const admit = vi.spyOn(engineHooks.codex, 'admit').mockReturnValue({ accepted: false, reason: 'codex_subagent' })
    const runtime = { backend: 'ptyhost', instance: 'p1', paneId: '%1' }
    const agent = { engine: 'codex', agentId: 'parent', runtimes: [runtime], primaryRuntimeKey: 'ptyhost\u0000p1\u0000%1', processIdentity: { pid: 4242, startMarker: 'fixture', executable: '<codex>' } } as unknown as RegisteredSession
    const byAgent = vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    try {
      const { base, headers } = await start({ resolveHookAgent: async () => agent })
      const post = async (instance: string) => (await fetch(`${base}/api/hook/session-start`, {
        method: 'POST', headers,
        body: JSON.stringify({ engine: 'codex', runtimeHints: [{ backend: 'ptyhost', instance, paneId: '%1' }], sessionId: `child-${instance}`, hookEvent: 'UserPromptSubmit' }),
      })).json()
      expect(await post('p2')).toEqual({ pending: true })
      expect(await post('p1')).toEqual({ ignored: true, reason: 'codex_subagent' })
    } finally { admit.mockRestore(); byAgent.mockRestore() }
  })

  it('runs targeted resolution and rejects a hook without a matching pane engine process', async () => {
    const resolveHookAgent = vi.fn(async () => null)
    const { handlers, base, headers } = await start({ resolveHookAgent })
    const response = await fetch(`${base}/api/hook/session-start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        engine: 'codex',
        tmuxPane: '%41',
        sessionId: '019fea92-e31a-7692-9c35-f616e9d458b7',
        cwd: '/work/demo',
      }),
    })

    expect(await response.json()).toEqual({ ignored: true, reason: 'no_matching_engine_process' })
    expect(resolveHookAgent).toHaveBeenCalledWith({
      engine: 'codex', tmuxPane: '%41', runtimeHints: [{ backend: 'tmux', paneId: '%41' }], callerPid: undefined,
      onWait: expect.any(Function), onTableWait: expect.any(Function),
    })
    expect(handlers.onRegistered).not.toHaveBeenCalled()
  })

  it('accepts a Herdr hint from a hook installed by an earlier build, and resolves by its tmux pane only', async () => {
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent })
    const response = await fetch(`${base}/api/hook/session-start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        engine: 'codex',
        tmuxPane: '%41',
        sessionId: '019fea92-e31a-7692-9c35-f616e9d458b7',
        runtimeHints: [
          { backend: 'tmux', paneId: '%41' },
          { backend: 'herdr', paneId: 'w1:p1', sessionName: 'default', socketPath: '/tmp/herdr.sock' },
        ],
      }),
    })

    expect(response.status).toBe(200)
    expect(resolveHookAgent).toHaveBeenCalledWith({
      engine: 'codex', tmuxPane: '%41', runtimeHints: [{ backend: 'tmux', paneId: '%41' }], callerPid: undefined,
      onWait: expect.any(Function), onTableWait: expect.any(Function),
    })
  })

  it('resolves a hook from a pty host pane (Windows) by its instance and pane', async () => {
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent })
    const response = await fetch(`${base}/api/hook/session-start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        engine: 'claude',
        sessionId: '7f3b1c2e-0a4d-4e5f-9a6b-1c2d3e4f5a6b',
        runtimeHints: [{ backend: 'ptyhost', instance: 'p2', paneId: '%1003' }],
        callerPid: 4242,
      }),
    })

    expect(response.status).toBe(200)
    expect(resolveHookAgent).toHaveBeenCalledWith({
      engine: 'claude', tmuxPane: undefined, runtimeHints: [{ backend: 'ptyhost', instance: 'p2', paneId: '%1003' }], callerPid: 4242,
      onWait: expect.any(Function), onTableWait: expect.any(Function),
    })
  })

  it.each(['p2-0.4.21-dev.win1', 'p2-h0123456789ab'])('resolves a hook from a versioned pty host\'s pane by its instance: %s', async (instance) => {
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent })
    const runtimeHints = [{ backend: 'ptyhost', instance, paneId: '%7' }]
    const response = await fetch(`${base}/api/hook/session-start`, {
      method: 'POST', headers, body: JSON.stringify({ engine: 'claude', sessionId: 'session-1', runtimeHints, callerPid: 4242 }),
    })
    expect(response.status).toBe(200)
    expect(resolveHookAgent).toHaveBeenCalledWith(expect.objectContaining({ runtimeHints }))
  })

  it('answers a hook whose agent has yet to record its process before the wait, and only logs what the wait finds', async () => {
    // The engine's hook command gives up on a reply after 500ms and then writes the registry itself, as for
    // a daemon that is down (hook/notify.mjs, fallbackRegister): held for the wait, its own row took the
    // agent's place under the running daemon. Answered first, it writes nothing.
    let found!: (agent: RegisteredSession | null) => void
    const resolveHookAgent = vi.fn(({ onWait }: { onWait?: () => void }) => {
      onWait?.()
      return new Promise<RegisteredSession | null>((resolve) => { found = resolve })
    })
    const { handlers, base, headers } = await start({ resolveHookAgent: resolveHookAgent as HookServerHandlers['resolveHookAgent'] })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const ignored = '[hooks] session- session-start ignored · no_matching_engine_process'
    const logged = called(log, (line) => line === ignored)
    try {
      // Answered while its agent is still being found: held for it, the reply would never come.
      const reply = await fetch(`${base}/api/hook/session-start`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ engine: 'claude', tmuxPane: '%7', sessionId: 'session-7', callerPid: 4242 }),
      })
      expect(reply.status).toBe(202)
      expect(await reply.json()).toMatchObject({ pending: false, retry: true })
      // The wait ends with no agent for it: said in the log, and nothing is answered twice.
      found(null)
      await logged
      expect(log).toHaveBeenCalledWith(ignored)
      expect(handlers.onRegistered).not.toHaveBeenCalled()
    } finally { log.mockRestore() }
  })

  it('ignores a hook whose only terminal is a Herdr pane', async () => {
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent })
    const response = await fetch(`${base}/api/hook/session-start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        engine: 'claude',
        sessionId: 'session-1',
        runtimeHints: [{ backend: 'herdr', paneId: 'w1:p1', sessionName: 'default' }],
      }),
    })

    expect(await response.json()).toEqual({ ignored: true, reason: 'not_in_terminal' })
    expect(resolveHookAgent).not.toHaveBeenCalled()
  })

  it('rejects hooks outside configured terminal contexts before attempting process resolution', async () => {
    const resolveHookAgent = vi.fn(async () => null)
    const { handlers, base, headers } = await start({ resolveHookAgent })
    const response = await fetch(`${base}/api/hook/session-start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ engine: 'claude', sessionId: 'session-1', cwd: '/work/demo' }),
    })

    expect(await response.json()).toEqual({ ignored: true, reason: 'not_in_terminal' })
    expect(resolveHookAgent).not.toHaveBeenCalled()
    expect(handlers.onRegistered).not.toHaveBeenCalled()
  })

  it('treats SessionEnd as a reconciliation hint and exposes no launcher websocket endpoint', async () => {
    const onSessionEnd = vi.fn()
    const agent = { engine: 'claude', sessionId: 'session-1', agentId: 'agent-1', runtimes: [], processIdentity: null } as unknown as RegisteredSession
    vi.spyOn(registry, 'bySession').mockReturnValue(agent)
    vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    const resolveHookAgent = vi.fn(async () => agent)
    const { base, headers } = await start({ onSessionEnd, resolveHookAgent })
    const ended = await fetch(`${base}/api/hook/session-end`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        engine: 'claude', sessionId: 'session-1', reason: 'clear', tmuxPane: '%1', callerPid: 123,
      }),
    })
    expect(await ended.json()).toEqual({ ok: true })
    expect(onSessionEnd).toHaveBeenCalledWith('session-1', 'clear')

    const legacy = await fetch(`${base}/api/machine-ws`)
    expect(legacy.status).toBe(404)
  })

  it('a session-end reason is logged as it is when it is one of Claude Code\'s own, else as a code or a length', async () => {
    const agent = { engine: 'claude', sessionId: 'session-1', agentId: 'agent-1', runtimes: [], processIdentity: null } as unknown as RegisteredSession
    vi.spyOn(registry, 'bySession').mockReturnValue(agent)
    vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    const { handlers, base, headers } = await start({ resolveHookAgent: async () => agent })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const reason of ['clear', 'prompt_input_exit', 'SOME_CODE', '/Users/sentinel/x']) {
      await fetch(`${base}/api/hook/session-end`, { method: 'POST', headers,
        body: JSON.stringify({ engine: 'claude', sessionId: 'session-1', reason, tmuxPane: '%1', callerPid: 123 }) })
    }
    const lines = log.mock.calls.map((call) => call.map(String).join(' ')).filter((line) => line.includes('session-end'))
    expect(lines).toEqual([
      '[hooks] session- session-end · reason=clear',
      '[hooks] session- session-end · reason=prompt_input_exit',
      '[hooks] session- session-end · reason=SOME_CODE',
      '[hooks] session- session-end · reason=text(17)',
    ])
    // The handler still gets the engine's word as it came.
    expect(handlers.onSessionEnd).toHaveBeenLastCalledWith('session-1', '/Users/sentinel/x')
  })

  it('a held hook is logged by its hold\'s code and its failure\'s kind', async () => {
    vi.spyOn(engineHooks.codex, 'admit').mockReturnValue({ accepted: true })
    const agent = { engine: 'codex', agentId: 'parent', runtimes: [{ backend: 'tmux', paneId: '%41' }], primaryRuntimeKey: 'tmux\u0000%41', processIdentity: { pid: 4242, startMarker: 'fixture', executable: '<codex>' } } as RegisteredSession
    vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    // The store's failure names its own file: the hold's sentence carries it to the person, never to the log.
    vi.spyOn(registry, 'register').mockRejectedValue(new Error('the store at /Users/sentinel/x is gone'))
    const onAdmissionHeld = vi.fn()
    const { base, headers } = await start({ resolveHookAgent: async () => agent, onAdmissionHeld })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const reason = 'Waiting for durable hook admission: the store at /Users/sentinel/x is gone'
    const held = called(onAdmissionHeld, (_agent, line) => line === reason)
    await fetch(`${base}/api/hook/session-start`, { method: 'POST', headers,
      body: JSON.stringify({ engine: 'codex', tmuxPane: '%41', sessionId: 'session-held', hookEvent: 'SessionStart' }) })
    await held
    expect(onAdmissionHeld).toHaveBeenCalledWith('parent', reason)
    const lines = log.mock.calls.map((call) => call.map(String).join(' ')).join('\n')
    expect(lines).not.toContain('sentinel')
    expect(lines).toContain('[hooks] session- SessionStart held · DURABLE_ADMISSION_WAIT · Error')
  })

  it('a hook held behind a settling Stop is logged by that hold\'s own code', async () => {
    vi.spyOn(engineHooks.codex, 'admit').mockReturnValue({ accepted: true })
    const agent = { engine: 'codex', agentId: 'parent', runtimes: [{ backend: 'tmux', paneId: '%41' }], primaryRuntimeKey: 'tmux\u0000%41', processIdentity: { pid: 4242, startMarker: 'fixture', executable: '<codex>' } } as RegisteredSession
    vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    const onAdmissionHeld = vi.fn()
    const { base, headers } = await start({ resolveHookAgent: async () => agent, onAdmissionHeld, hookAdmissionBlocked: () => true })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const reason = 'Waiting for Stop to settle before admitting the hook.'
    const held = called(onAdmissionHeld, (_agent, line) => line === reason)
    await fetch(`${base}/api/hook/session-start`, { method: 'POST', headers,
      body: JSON.stringify({ engine: 'codex', tmuxPane: '%41', sessionId: 'session-held', hookEvent: 'SessionStart' }) })
    await held
    expect(onAdmissionHeld).toHaveBeenCalledWith('parent', reason)
    expect(log.mock.calls.map((call) => call.map(String).join(' '))).toContain('[hooks] session- SessionStart held · STOP_SETTLING')
  })

  it('rejects every unauthenticated mutating hook request', async () => {
    const { base, handlers } = await start()
    const response = await fetch(`${base}/api/hook/session-end`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-1' }),
    })
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'UNAUTHORIZED' })
    expect(handlers.onSessionEnd).not.toHaveBeenCalled()
  })

  it.each([
    [{ engine: 'claude', sessionId: 'session-1', tmuxPane: '%1', unknown: true }],
    [{ engine: 'claude', sessionId: 'session-1', runtimeHints: [{ backend: 'tmux', paneId: '%1', extra: true }] }],
    [{ engine: 'claude', sessionId: 'session-1', runtimeHints: [{ backend: 'ptyhost', instance: 'p1', paneId: '%1', extra: true }] }],
    [{ engine: 'claude', sessionId: 'session-1', runtimeHints: [{ backend: 'ptyhost', instance: 'host', paneId: '%1' }] }],
    [{ engine: 'claude', sessionId: 'session-1', runtimeHints: [{ backend: 'ptyhost', instance: 'p2-0.4.21 x', paneId: '%1' }] }],
    [{ engine: 'claude', sessionId: 'session-1', runtimeHints: [{ backend: 'ptyhost', instance: 'p2-', paneId: '%1' }] }],
    [{ engine: 'claude', sessionId: 'session-1', runtimeHints: [{ backend: 'ptyhost', instance: 'p1', paneId: '1' }] }],
    [{ engine: 'claude', sessionId: 'session-1', runtimeHints: [{ backend: 'ptyhost', instance: 'p1' }] }],
    [{ engine: 'claude', sessionId: 'session-1', runtimeHints: [{ backend: 'ptyhost', instance: 1, paneId: '%1' }] }],
    [{ engine: 'claude', sessionId: 'session-1', runtimeHints: [{ backend: 'ptyhost', instance: 'p1', paneId: '%1\n' }] }],
    [{ engine: 'claude', sessionId: 'session-1', tmuxPane: '%1', source: { forged: true } }],
    [{ engine: 'claude', sessionId: 'session-1', tmuxPane: '%1', input: 'x'.repeat(128 * 1024 + 1) }],
    [null],
  ])('rejects malformed or unknown hook fields before process resolution', async (body) => {
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent })
    const response = await fetch(`${base}/api/hook/session-start`, {
      method: 'POST', headers, body: JSON.stringify(body),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid hook body' })
    expect(resolveHookAgent).not.toHaveBeenCalled()
  })

  it.each([
    ['ok', 200], ['invalid', 400], ['dropped', 200],
  ] as const)('answers %s from onObserved with %i', async (outcome, status) => {
    const onObserved = vi.fn(() => outcome)
    const { base, headers } = await start({ onObserved })
    const response = await fetch(`${base}/api/hook/observed`, { method: 'POST', headers, body: JSON.stringify({ engine: 'claude' }) })
    expect(response.status).toBe(status)
    expect(onObserved).toHaveBeenCalledWith({ engine: 'claude' })
  })

  it('answers 200 to /api/hook/observed when no handler is wired', async () => {
    const { base, headers } = await start()
    expect((await fetch(`${base}/api/hook/observed`, { method: 'POST', headers, body: '{}' })).status).toBe(200)
  })

  it('answers 400 to a bad json body on /api/hook/observed', async () => {
    const onObserved = vi.fn(() => 'ok' as const)
    const { base, headers } = await start({ onObserved })
    expect((await fetch(`${base}/api/hook/observed`, { method: 'POST', headers, body: '{nope' })).status).toBe(400)
    expect(onObserved).not.toHaveBeenCalled()
  })

  it('answers 400 to a 4097-byte body', async () => {
    const onObserved = vi.fn(() => 'ok' as const)
    const { base, headers } = await start({ onObserved })
    const body = JSON.stringify({ pad: 'x'.repeat(4097 - 10) })
    expect(Buffer.byteLength(body)).toBe(4097)
    expect((await fetch(`${base}/api/hook/observed`, { method: 'POST', headers, body })).status).toBe(400)
    expect(onObserved).not.toHaveBeenCalled()
  })

  it('answers 401 without the hook token', async () => {
    const onObserved = vi.fn(() => 'ok' as const)
    const { base } = await start({ onObserved })
    const response = await fetch(`${base}/api/hook/observed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(response.status).toBe(401)
    expect(onObserved).not.toHaveBeenCalled()
  })

  describe('the mod\'s inbox route', () => {
    const INBOX = '/api/hook/inbox'
    const POLL = { sessionId: 'session-1' }
    const post = (base: string, path: string, headers: Record<string, string>, body: string, signal?: AbortSignal) =>
      fetch(`${base}${path}`, { method: 'POST', headers, body, signal })

    it('/api/hook/inbox answers 401 without the hook token', async () => {
      const handler = vi.fn(async () => 'invalid' as const)
      const { base } = await start({ onInbox: handler })
      expect((await post(base, INBOX, { 'content-type': 'application/json' }, '{}')).status).toBe(401)
      expect(handler).not.toHaveBeenCalled()
    })

    it('/api/hook/inbox answers 400 to a bad json body', async () => {
      const handler = vi.fn(async () => 'invalid' as const)
      const { base, headers } = await start({ onInbox: handler })
      expect((await post(base, INBOX, headers, '{nope')).status).toBe(400)
      expect(handler).not.toHaveBeenCalled()
    })

    it('/api/hook/inbox answers 400 to a body one byte over its limit, and takes one at it', async () => {
      const limit = 1024
      const handler = vi.fn(async () => 'invalid' as const)
      const { base, headers } = await start({ onInbox: handler })
      // `{"pad":""}` is 10 bytes.
      const padded = (bytes: number): string => JSON.stringify({ pad: 'x'.repeat(bytes - 10) })
      expect(Buffer.byteLength(padded(limit + 1))).toBe(limit + 1)
      expect((await post(base, INBOX, headers, padded(limit + 1))).status).toBe(400)
      expect(handler).not.toHaveBeenCalled()
      await post(base, INBOX, headers, padded(limit))
      expect(handler).toHaveBeenCalledTimes(1)
    })

    it('/api/hook/inbox answers 400 when the handler says invalid', async () => {
      const handler = vi.fn(async () => 'invalid' as const)
      const { base, headers } = await start({ onInbox: handler })
      expect((await post(base, INBOX, headers, JSON.stringify({ sessionId: 'session-1' }))).status).toBe(400)
      expect(handler).toHaveBeenCalledWith({ sessionId: 'session-1' }, expect.any(AbortSignal))
    })

    // The dial only shows a waiting prompt (docs/specs/2026-11-13-device-claude-orca.md): no route answers one.
    it('/api/hook/approval is no route: 404, with no decision', async () => {
      const { base, headers } = await start()
      const response = await post(base, '/api/hook/approval', headers, JSON.stringify({ sessionId: 'session-1', tool: 'Bash', summary: 'npm test' }))
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'not found' })
    })

    it.each([
      [{ text: 'run the tests' }, 200, { text: 'run the tests' }],
      [{}, 200, {}],
      ['off', 503, { error: 'NO_DEVICE' }],
    ] as const)('/api/hook/inbox answers %j with %i', async (answer, status, reply) => {
      const onInbox = vi.fn(async () => answer)
      const { base, headers } = await start({ onInbox })
      const response = await post(base, '/api/hook/inbox', headers, JSON.stringify({ sessionId: 'session-1' }))
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual(reply)
    })

    it('/api/hook/inbox answers 503 when no handler is wired', async () => {
      const { base, headers } = await start()
      const response = await post(base, '/api/hook/inbox', headers, JSON.stringify({ sessionId: 'session-1' }))
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'NO_DEVICE' })
    })

    // Answered 503 at once, the mod asked again only a minute later, and a dial plugged in meanwhile had no poll to take
    // its words (core/deviceHookCalls.ts).
    it('/api/hook/inbox holds a poll while no dial watches, and answers it 200 {} once one does', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      onTestFinished(() => { vi.useRealTimers() })
      let watching = false
      const calls = createDeviceHookCalls({ ready: () => watching, devices: () => undefined, newId: () => 'p1' })
      // The poll is waited for where the calls take it, not for a second: a busy Mac's peer lookup takes longer (#6071).
      let take!: () => void
      const taken = new Promise<void>((resolve) => { take = resolve })
      const onInbox: typeof calls.onInbox = (body, gone) => {
        const answer = calls.onInbox(body, gone)
        take()
        return answer
      }
      const peer = slowPeer()
      const { base, headers } = await start({ onInbox }, { peerAccount: peer.peerAccount })
      let answered = false
      const response = post(base, INBOX, headers, JSON.stringify(POLL)).finally(() => { answered = true })
      peer.release()
      await taken
      expect(calls.open().polls).toBe(1)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(answered).toBe(false)
      watching = true
      calls.watching()
      await vi.advanceTimersByTimeAsync(0)
      expect((await response).status).toBe(200)
      expect(await (await response).json()).toEqual({})
    })

    it('/api/hook/inbox aborts its signal when the client goes before the answer', async () => {
      let answer!: (value: { text?: string }) => void
      let reached!: (gone: AbortSignal) => void
      const held = new Promise<AbortSignal>((resolve) => { reached = resolve })
      const handler = vi.fn((_body: unknown, gone: AbortSignal) => {
        reached(gone)
        return new Promise<{ text?: string }>((resolve) => { answer = resolve })
      })
      const { base, headers } = await start({ onInbox: handler })
      const client = new AbortController()
      const request = post(base, INBOX, headers, JSON.stringify(POLL), client.signal).catch(() => 'gone')
      const gone = await held
      expect(gone.aborted).toBe(false)
      const aborted = new Promise<void>((resolve) => gone.addEventListener('abort', () => resolve(), { once: true }))
      client.abort()
      expect(await request).toBe('gone')
      await aborted
      // The answer that comes after has nobody to go to.
      answer({ text: 'late' })
    })

    // Over TCP, who is calling is looked up before any route (audit H1). A client gone during that closed before the route
    // listened for it: the route never saw it go, and sat reading a body that never comes.
    it('/api/hook/inbox lets go of a client that went while who it is was looked up, reading and forwarding nothing', async () => {
      const handler = vi.fn(async () => 'invalid' as const)
      let answered!: () => void
      const lookedUp = new Promise<void>((resolve) => { answered = resolve })
      // The lookup answers only once the client has gone.
      const peerAccount = (socket: Socket) => new Promise<boolean>((resolve) => socket.once('close', () => { resolve(true); answered() }))
      const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn(), onInbox: handler }, { peerAccount })
      server = started.server
      const arrived: IncomingMessage[] = []
      let arrive!: () => void
      const reached = new Promise<void>((resolve) => { arrive = resolve })
      server.prependListener('request', (req: IncomingMessage) => { arrived.push(req); arrive() })
      const client = new AbortController()
      const request = fetch(`http://127.0.0.1:${started.port}${INBOX}`, {
        method: 'POST', body: JSON.stringify(POLL), signal: client.signal,
        headers: { 'content-type': 'application/json', 'x-harness-hook-token': readHookCredential(env.ADAPTER_DATA_DIR)! },
      }).catch(() => 'gone')
      await reached
      expect(arrived).toHaveLength(1)
      client.abort()
      expect(await request).toBe('gone')
      await lookedUp
      // Every step the route takes after the lookup has run.
      await new Promise((resolve) => setImmediate(resolve))
      expect(arrived[0].listenerCount('data')).toBe(0)
      expect(handler).not.toHaveBeenCalled()
    })

    it('/api/hook/inbox leaves its signal alone once the answer is written', async () => {
      let seen: AbortSignal | undefined
      const handler = vi.fn(async (_body: unknown, gone: AbortSignal) => {
        seen = gone
        return {}
      })
      const { base, headers } = await start({ onInbox: handler })
      // This listener runs before the route's own: by the time it resolves, the route has heard the close too.
      const closed = new Promise<void>((resolve) => server!.once('request', (_req, res) => res.once('close', () => resolve())))
      const response = await post(base, INBOX, headers, JSON.stringify(POLL))
      expect(response.status).toBe(200)
      await response.text()
      await closed
      expect(seen?.aborted).toBe(false)
    })
  })

  it.each([
    ['/api/hook/session-end', { reason: 'clear' }, 'onSessionEnd'],
    ['/api/hook/turn-start', {}, 'onTurnStart'],
    ['/api/hook/tool-start', { toolUseId: 'tool-1', toolName: 'Task' }, 'onToolStart'],
    ['/api/hook/turn-stop', { status: 'error' }, 'onTurnStop'],
    ['/api/hook/wait', { hookEvent: 'PermissionRequest' }, 'onPersonWait'],
    ['/api/hook/subagent', { hookEvent: 'SubagentStart' }, 'onSubagent'],
  ] as const)('rejects a forged bound-session mutation on %s', async (path, extra, handlerName) => {
    const handler = vi.fn()
    const resolveHookAgent = vi.fn(async () => ({
      engine: 'claude', sessionId: 'real-session', agentId: 'agent-1',
    } as never))
    const { base, headers } = await start({ [handlerName]: handler, resolveHookAgent })
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        engine: 'claude', sessionId: 'forged-session', tmuxPane: '%1', callerPid: 123, ...extra,
      }),
    })

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'UNBOUND_HOOK' })
    expect(handler).not.toHaveBeenCalled()
  })

  it('hands a Stop on with when its engine ran it, and holds it as long as a test asks', async () => {
    const onTurnStop = vi.fn()
    const agent = { engine: 'claude', sessionId: 'real-session', agentId: 'agent-1', runtimes: [], processIdentity: null } as unknown as RegisteredSession
    vi.spyOn(registry, 'bySession').mockReturnValue(agent)
    vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    const resolveHookAgent = vi.fn(async () => agent)
    const stop = (base: string, headers: Record<string, string>) => fetch(`${base}/api/hook/turn-stop`, {
      method: 'POST', headers, body: JSON.stringify({ engine: 'claude', sessionId: 'real-session', tmuxPane: '%1', callerPid: 123 }),
    })
    const { base, headers } = await start({ onTurnStop, resolveHookAgent })
    expect((await stop(base, { ...headers, 'x-harness-hook-fired-at': '1700000000000' })).status).toBe(200)
    expect(onTurnStop).toHaveBeenLastCalledWith({ sessionId: 'real-session', status: undefined, transcriptPath: undefined, firedAt: 1_700_000_000_000, arrivedAt: expect.any(Number) })
    // A hook client too old to say: as before.
    expect((await stop(base, headers)).status).toBe(200)
    expect(onTurnStop).toHaveBeenLastCalledWith({ sessionId: 'real-session', status: undefined, transcriptPath: undefined, arrivedAt: expect.any(Number) })
    server?.close()
    const held = await start({ onTurnStop, resolveHookAgent, stopHookDelayMs: 50 })
    onTurnStop.mockClear()
    const handedOn = called(onTurnStop)
    expect((await stop(held.base, held.headers)).status).toBe(200)
    expect(onTurnStop).not.toHaveBeenCalled()
    await handedOn
    expect(onTurnStop).toHaveBeenCalledOnce()
  })

  // #5620: the kind of a Claude Code StopFailure decides its card's words (engines/kit/stopHook.ts).
  // The core reads Claude Code's own kinds alone: any other text a hook sends reaches it as `unknown`, and a hook too old
  // to send one sends none.
  it('hands a StopFailure\'s kind on and logs it, one that is not Claude Code\'s own as unknown', async () => {
    const onTurnStop = vi.fn()
    const agent = { engine: 'claude', sessionId: 'real-session', agentId: 'agent-1', runtimes: [], processIdentity: null } as unknown as RegisteredSession
    vi.spyOn(registry, 'bySession').mockReturnValue(agent)
    vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    const { base, headers } = await start({ onTurnStop, resolveHookAgent: async () => agent })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const reason of ['server_error', 'rate_limit', '/Users/sentinel/x', undefined]) {
      await fetch(`${base}/api/hook/turn-stop`, { method: 'POST', headers, body: JSON.stringify({
        engine: 'claude', sessionId: 'real-session', status: 'error', reason, tmuxPane: '%1', callerPid: 123 }) })
    }
    expect(onTurnStop.mock.calls.map(([stop]) => stop.reason)).toEqual(['server_error', 'rate_limit', 'unknown', undefined])
    expect(log.mock.calls.map((call) => call.map(String).join(' ')).filter((line) => line.includes('turn-stop'))).toEqual([
      '[hooks] real-ses turn-stop · status=error · reason=server_error',
      '[hooks] real-ses turn-stop · status=error · reason=rate_limit',
      '[hooks] real-ses turn-stop · status=error · reason=unknown',
      '[hooks] real-ses turn-stop · status=error',
    ])
  })

  it('reads when a hook was run from its header, and nothing else as that', () => {
    expect(hookFiredAt({ headers: { 'x-harness-hook-fired-at': '1700000000000' } })).toBe(1_700_000_000_000)
    for (const value of [undefined, '', 'soon', '-5', '0', '1.5', '1e400']) {
      expect(hookFiredAt({ headers: { 'x-harness-hook-fired-at': value } })).toBeUndefined()
    }
  })

  describe('the wait and subagent routes', () => {
    const hook = (base: string, headers: Record<string, string>, path: string, extra: Record<string, unknown> = {}) =>
      fetch(`${base}${path}`, { method: 'POST', headers,
        body: JSON.stringify({ engine: 'claude', sessionId: 'real-session', tmuxPane: '%1', callerPid: 123, ...extra }) })

    it('hands a wait on with when its engine ran it', async () => {
      const onPersonWait = vi.fn()
      const { base, headers } = await start({ onPersonWait, resolveHookAgent: bound() })
      const waited = await hook(base, { ...headers, 'x-harness-hook-fired-at': '1700000000000' }, '/api/hook/wait',
        { hookEvent: 'PermissionRequest', toolName: 'Bash' })
      expect(waited.status).toBe(200)
      expect(await waited.json()).toEqual({ ok: true })
      expect(onPersonWait).toHaveBeenLastCalledWith({ sessionId: 'real-session', firedAt: 1_700_000_000_000 })
      // A hook client too old to say: the wait is handed on with no time.
      expect((await hook(base, headers, '/api/hook/wait', { hookEvent: 'PermissionRequest' })).status).toBe(200)
      expect(onPersonWait.mock.lastCall).toStrictEqual([{ sessionId: 'real-session' }])
    })

    it('a subagent hook says started or stopped by its event, and any other event is refused', async () => {
      const onSubagent = vi.fn()
      const resolveHookAgent = bound()
      const { base, headers } = await start({ onSubagent, resolveHookAgent })
      expect((await hook(base, headers, '/api/hook/subagent', { hookEvent: 'SubagentStart' })).status).toBe(200)
      expect(onSubagent).toHaveBeenLastCalledWith({ sessionId: 'real-session', started: true })
      // With when its engine ran it: a stop can be taken before its start (core/turns/turnHooks.ts).
      expect((await hook(base, { ...headers, 'x-harness-hook-fired-at': '1700000000000' }, '/api/hook/subagent',
        { hookEvent: 'SubagentStop' })).status).toBe(200)
      expect(onSubagent).toHaveBeenLastCalledWith({ sessionId: 'real-session', started: false, firedAt: 1_700_000_000_000 })
      onSubagent.mockClear()
      resolveHookAgent.mockClear()
      for (const extra of [{ hookEvent: 'Stop' }, { hookEvent: 'subagentstart' }, {}]) {
        const refused = await hook(base, headers, '/api/hook/subagent', extra)
        expect(refused.status).toBe(400)
        expect(await refused.json()).toEqual({ error: 'invalid hook body' })
      }
      expect(onSubagent).not.toHaveBeenCalled()
      expect(resolveHookAgent).not.toHaveBeenCalled()
    })

    // In headers, as every fact a daemon of an older build does not know: it refuses a body with a field it does not list,
    // and would lose the hook during an update.
    it('a subagent hook names its subagent, and a Stop what runs; what is not one is as if absent', async () => {
      const onSubagent = vi.fn(), onTurnStop = vi.fn()
      const { base, headers } = await start({ onSubagent, onTurnStop, resolveHookAgent: bound() })
      const started = async (id: string) => {
        expect((await hook(base, { ...headers, 'x-harness-hook-subagent': id }, '/api/hook/subagent', { hookEvent: 'SubagentStart' })).status).toBe(200)
        return onSubagent.mock.lastCall![0]
      }
      expect(await started('a0f1')).toStrictEqual({ sessionId: 'real-session', started: true, subagentId: 'a0f1' })
      for (const bad of ['', '../x', 'x'.repeat(65)]) expect(await started(bad), bad).toStrictEqual({ sessionId: 'real-session', started: true })
      const stopped = async (list: string) => {
        expect((await hook(base, { ...headers, 'x-harness-hook-running': list }, '/api/hook/turn-stop')).status).toBe(200)
        return onTurnStop.mock.lastCall![0].running
      }
      expect(await stopped('{"ids":["a0f1","wf"],"unnamed":true,"command":"x"}')).toStrictEqual({ ids: ['a0f1', 'wf'], unnamed: true })
      expect(await stopped('{"ids":[]}')).toStrictEqual({ ids: [] })
      const many = JSON.stringify({ ids: Array.from({ length: 65 }, (_, i) => `a${i}`) })
      for (const bad of ['', 'a0f1', '[]', '{"ids":["../x"]}', '{"ids":[],"unnamed":1}', many]) expect(await stopped(bad), bad).toBeUndefined()
      // The longest list there is fits Node's limit for a request's headers.
      const most = { ids: Array.from({ length: 64 }, (_, i) => `${i}`.padStart(64, 'x')), unnamed: true }
      expect(await stopped(JSON.stringify(most))).toEqual(most)
    })

    // #6412: Claude Code's own Stop says the level the session is at; no record says one chosen in its turn.
    it('a Stop names the level it ends at, and any other word is as if absent', async () => {
      const onTurnStop = vi.fn()
      const { base, headers } = await start({ onTurnStop, resolveHookAgent: bound() })
      const stopped = async (level: string) => {
        expect((await hook(base, { ...headers, 'x-harness-hook-effort': level }, '/api/hook/turn-stop')).status).toBe(200)
        return onTurnStop.mock.lastCall![0]
      }
      for (const level of ['low', 'ultracode']) expect(await stopped(level)).toMatchObject({ sessionId: 'real-session', effort: level })
      for (const bad of ['', 'highest', 'HIGH', 'high; rm']) expect(await stopped(bad), bad).not.toHaveProperty('effort')
    })

    // What the person is asked is theirs: a wait says only that the engine waits, and when.
    it('refuses a wait that carries a tool\'s input or a prompt', async () => {
      const onPersonWait = vi.fn()
      const resolveHookAgent = bound()
      const { base, headers } = await start({ onPersonWait, resolveHookAgent })
      for (const extra of [{ input: { command: 'ls' } }, { prompt: 'go on' }]) {
        const refused = await hook(base, headers, '/api/hook/wait', { hookEvent: 'PermissionRequest', ...extra })
        expect(refused.status).toBe(400)
        expect(await refused.json()).toEqual({ error: 'invalid hook body' })
      }
      expect(onPersonWait).not.toHaveBeenCalled()
      expect(resolveHookAgent).not.toHaveBeenCalled()
    })

    // A pane whose binding went stale sends one on every turn: a line a minute says it, as a refused host is said, on
    // every route, whichever session and route it was for.
    it('says an unbound hook at most once a minute on any route, and answers each one 403', async () => {
      const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const handlers = { onPersonWait: vi.fn(), onSubagent: vi.fn(), onTurnStop: vi.fn(), onSessionEnd: vi.fn(), onToolStart: vi.fn(),
          onTurnStart: vi.fn() }
        const { base, headers } = await start(handlers)
        const unbound = async (path: string, sessionId?: string) => {
          const refused = await hook(base, headers, path, { sessionId, hookEvent: 'SubagentStart', toolUseId: 'tool-1', toolName: 'Read' })
          expect(refused.status).toBe(403)
          expect(await refused.json()).toEqual({ error: 'UNBOUND_HOOK' })
        }
        await unbound('/api/hook/session-end', 'gone0001')
        await unbound('/api/hook/wait', 'gone0002')
        for (const [path, sessionId] of [['/api/hook/tool-start', 'gone0001'], ['/api/hook/turn-start', 'gone0002'],
          ['/api/hook/turn-stop', 'gone0001'], ['/api/hook/subagent', 'gone0003'], ['/api/hook/wait', undefined]] as const) {
          vi.setSystemTime(Date.now() + 60_001)
          await unbound(path, sessionId)
        }
        expect(said.mock.calls.filter(([line]) => String(line).includes('unbound'))).toEqual([
          ['[hooks] gone0001 session-end refused · unbound'],
          ['[hooks] gone0001 tool-start refused · unbound'],
          ['[hooks] gone0002 turn-start refused · unbound'],
          ['[hooks] gone0001 turn-stop refused · unbound'],
          ['[hooks] gone0003 subagent refused · unbound'],
          ['[hooks] ? wait refused · unbound'],
        ])
        for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled()
      } finally { vi.useRealTimers() }
    })

    it('needs the hook token on each', async () => {
      const handlers = { onPersonWait: vi.fn(), onSubagent: vi.fn() }
      const { base } = await start({ ...handlers, resolveHookAgent: bound() })
      for (const path of ['/api/hook/wait', '/api/hook/subagent']) {
        const refused = await hook(base, { 'content-type': 'application/json' }, path, { hookEvent: 'SubagentStart' })
        expect(refused.status).toBe(401)
        expect(await refused.json()).toEqual({ error: 'UNAUTHORIZED' })
      }
      for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled()
    })

    it('answers 400 to a body that is not JSON on every bound route', async () => {
      const { base, headers } = await start({ resolveHookAgent: bound() })
      for (const path of ['/api/hook/session-end', '/api/hook/tool-start', '/api/hook/turn-start', '/api/hook/wait', '/api/hook/subagent']) {
        const refused = await fetch(`${base}${path}`, { method: 'POST', headers, body: '{' })
        expect(refused.status).toBe(400)
        expect(await refused.json()).toEqual({ error: 'bad json' })
      }
    })
  })

  // A cut Claude Code dialog's words, from its AskUserQuestion hook (#4874): the core's one opening for what a person is
  // asked, so one typed shape for a bound Claude Code session, every field bounded, and every other input refused.
  describe('the question route', () => {
    const asked = { engine: 'claude', sessionId: 'real-session', tmuxPane: '%1', callerPid: 123,
      questions: [{ question: 'Which region?', options: ['us-east-1', 'eu-west-1'] }] }
    const ask = (base: string, headers: Record<string, string>, body: unknown) =>
      fetch(`${base}/api/hook/question`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) })
    const refusedAs = async (response: Response, error: string) => {
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error })
    }

    it('hands a bound Claude Code session\'s questions on', async () => {
      const onHookQuestion = vi.fn()
      const { base, headers } = await start({ onHookQuestion, resolveHookAgent: bound() })
      const taken = await ask(base, headers, asked)
      expect(taken.status).toBe(200)
      expect(await taken.json()).toEqual({ ok: true })
      expect(onHookQuestion).toHaveBeenCalledOnce()
      expect(onHookQuestion).toHaveBeenCalledWith({ sessionId: 'real-session', questions: asked.questions })
      // From a Harness pty host pane, named by its hint alone, as most agents run.
      const { tmuxPane: _pane, ...paneless } = asked
      const hinted = await ask(base, headers, { ...paneless, runtimeHints: [{ backend: 'ptyhost', instance: 'p1', paneId: '%3' }] })
      expect(hinted.status).toBe(200)
      expect(onHookQuestion).toHaveBeenCalledTimes(2)
      // Any line the hook folds and masks: other scripts, a mask, a number put in front.
      const questions = [{ question: 'Café, 東京 or Zürich? 😀', options: ['Use [secret] now', '(2) Use [secret]', '¡\u00a1\ud800\udc00\udbff\udfff'] }]
      expect((await ask(base, headers, { ...asked, questions })).status).toBe(200)
      expect(onHookQuestion).toHaveBeenLastCalledWith({ sessionId: 'real-session', questions })
    })

    it('refuses every other shape, before it asks who sent it, and says so without the words', async () => {
      const onHookQuestion = vi.fn()
      const resolveHookAgent = bound()
      const { base, headers } = await start({ onHookQuestion, resolveHookAgent })
      const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const [first] = asked.questions
      const shapes = [
        null, [], 'Which region?', [asked],
        // A wait's other fields: a tool's input, a prompt, the hook's own names.
        { ...asked, input: {} }, { ...asked, prompt: 'x' }, { ...asked, toolName: 'AskUserQuestion' }, { ...asked, hookEvent: 'PreToolUse' },
        { ...asked, transcriptPath: '/tmp/t.jsonl' },
        // Claude Code only, for a session it names.
        { ...asked, engine: 'codex' }, { ...asked, engine: undefined }, { ...asked, sessionId: undefined }, { ...asked, sessionId: '' },
        { ...asked, sessionId: 7 }, { ...asked, sessionId: 's'.repeat(201) },
        // The fields that say who sent it, held to the wait's own rules.
        { ...asked, tmuxPane: '%'.repeat(33) }, { ...asked, callerPid: -1 }, { ...asked, runtimeHints: [{ backend: 'tmux', paneId: 'one' }] },
        // The questions: 1 to 4, each exactly a question and its option labels, each a line of text.
        { ...asked, questions: undefined }, { ...asked, questions: 'Which region?' }, { ...asked, questions: [] },
        { ...asked, questions: first }, { ...asked, questions: [null] }, { ...asked, questions: [[first.question, first.options]] },
        { ...asked, questions: [{ ...first, header: 'Region' }] }, { ...asked, questions: [{ ...first, multiSelect: false }] },
        { ...asked, questions: [{ options: first.options }] }, { ...asked, questions: [{ question: first.question }] },
        { ...asked, questions: [{ question: '', options: ['a'] }] }, { ...asked, questions: [{ question: 7, options: ['a'] }] },
        { ...asked, questions: [{ question: 'Q', options: [] }] }, { ...asked, questions: [{ question: 'Q', options: 'a' }] },
        { ...asked, questions: [{ question: 'Q', options: [''] }] }, { ...asked, questions: [{ question: 'Q', options: [null] }] },
        { ...asked, questions: [{ question: 'Q', options: [{ label: 'a', description: 'b' }] }] },
        { ...asked, questions: [{ question: 'Q\nnext', options: ['a'] }] }, { ...asked, questions: [{ question: 'Q\u001b[2J', options: ['a'] }] },
        { ...asked, questions: [{ question: 'Q', options: ['a\u007f'] }] }, { ...asked, questions: [{ question: 'Q', options: ['a\tb'] }] },
        // Text no screen shows, which a reader may act on or fail to read: a C1 control (U+009B is a terminal's CSI,
        // U+0085 a line break), half of a surrogate pair (the dial's JSON parser refuses the whole frame).
        { ...asked, questions: [{ question: 'Q\u009b2J', options: ['a'] }] }, { ...asked, questions: [{ question: 'Q', options: ['a\u0085b'] }] },
        { ...asked, questions: [{ question: 'Q\ud800', options: ['a'] }] }, { ...asked, questions: [{ question: 'Q', options: ['\udc00a'] }] },
        // The ends of each range: C1's first and last, a pair's halves alone or swapped.
        { ...asked, questions: [{ question: 'Q\u0080', options: ['a'] }] }, { ...asked, questions: [{ question: 'Q', options: ['a\u009f'] }] },
        { ...asked, questions: [{ question: 'Q\udbff', options: ['a'] }] }, { ...asked, questions: [{ question: 'Q', options: ['a\udfff'] }] },
        { ...asked, questions: [{ question: 'Q\udc00\ud800', options: ['a'] }] },
        // One line as the hook folds it: no other line break, no white space at its ends or doubled.
        { ...asked, questions: [{ question: 'Q next', options: ['a'] }] }, { ...asked, questions: [{ question: 'Q', options: [' a'] }] },
        { ...asked, questions: [{ question: 'Q ', options: ['a'] }] }, { ...asked, questions: [{ question: 'Q', options: ['a  b'] }] },
        { ...asked, questions: [{ question: 'Q', options: ['a b'] }] }, { ...asked, questions: [{ question: ' ', options: ['a'] }] },
      ].map((shape) => JSON.stringify(shape))
      // JSON.parse makes `__proto__` a field of its own, which is no field of the shape.
      shapes.push(
        '{"engine":"claude","sessionId":"real-session","tmuxPane":"%1","questions":[{"question":"Q","options":["a"]}],"__proto__":{}}',
        '{"engine":"claude","sessionId":"real-session","tmuxPane":"%1","questions":[{"question":"Q","options":["a"],"__proto__":{}}]}',
      )
      for (const body of shapes) await refusedAs(await ask(base, headers, body), 'invalid hook question')
      expect(onHookQuestion).not.toHaveBeenCalled()
      expect(resolveHookAgent).not.toHaveBeenCalled()
      expect(said.mock.calls).toEqual(shapes.map(() => ['[hooks] question refused · invalid']))
    })

    it('takes each bound exactly, and refuses one unit more', async () => {
      expect(HOOK_QUESTION_BOUNDS).toEqual({ questions: 4, options: 8, question: 2000, label: 200, callId: 128, bodyBytes: 49152 })
      const onHookQuestion = vi.fn()
      const { base, headers } = await start({ onHookQuestion, resolveHookAgent: bound() })
      // In UTF-16 units, as a JavaScript string counts them: an emoji is two.
      const question = '😀'.repeat(1000), label = '😀'.repeat(100)
      const most = Array.from({ length: 4 }, () => ({ question, options: Array.from({ length: 8 }, () => label) }))
      for (const questions of [most, [{ question: 'Q', options: ['a'] }]]) {
        expect((await ask(base, headers, { ...asked, questions })).status).toBe(200)
        expect(onHookQuestion).toHaveBeenLastCalledWith({ sessionId: 'real-session', questions })
      }
      for (const questions of [
        [...most, most[0]],
        [{ question, options: [...most[0].options, label] }],
        [{ question: `${question}x`, options: ['a'] }],
        [{ question: 'Q', options: [`${label}x`] }],
      ]) await refusedAs(await ask(base, headers, { ...asked, questions }), 'invalid hook question')
      expect(onHookQuestion).toHaveBeenCalledTimes(2)
    })

    it('refuses a body past its own limit, and one that is not JSON', async () => {
      const onHookQuestion = vi.fn()
      const resolveHookAgent = bound()
      const { base, headers } = await start({ onHookQuestion, resolveHookAgent })
      const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
      // A good question padded with JSON's own white space: the limit is the body's bytes, whatever it holds.
      const text = JSON.stringify(asked)
      const padded = (bytes: number) => `${text.slice(0, -1)}${' '.repeat(bytes - Buffer.byteLength(text))}}`
      expect((await ask(base, headers, padded(49_152))).status).toBe(200)
      for (const body of [padded(49_153), '{', '']) await refusedAs(await ask(base, headers, body), 'bad json')
      expect(onHookQuestion).toHaveBeenCalledOnce()
      expect(resolveHookAgent).toHaveBeenCalledOnce()
      expect(said.mock.calls).toEqual([0, 1, 2].map(() => ['[hooks] question refused · bad json']))
    })

    it('refuses a question for a session its sender is not bound to, and without the hook token', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const onHookQuestion = vi.fn()
        // The hook's process is the agent of real-session; other-session is bound to another agent.
        const sender = { engine: 'claude', sessionId: 'real-session', agentId: 'agent-1', runtimes: [], processIdentity: null } as unknown as RegisteredSession
        const other = { ...sender, sessionId: 'other-session', agentId: 'agent-2' } as RegisteredSession
        vi.spyOn(registry, 'bySession').mockImplementation((id) => id === 'other-session' ? other : undefined)
        const { base, headers } = await start({ onHookQuestion, resolveHookAgent: vi.fn(async () => sender) })
        const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const forged = async (sessionId: string) => {
          const refused = await ask(base, headers, { ...asked, sessionId })
          expect(refused.status).toBe(403)
          expect(await refused.json()).toEqual({ error: 'UNBOUND_HOOK' })
        }
        await forged('forged-session')
        await forged('other-session')
        vi.setSystemTime(Date.now() + 60_001)
        await forged('other-session')
        for (const token of [undefined, 'not-the-token']) {
          const refused = await ask(base, { 'content-type': 'application/json', ...(token ? { 'x-harness-hook-token': token } : {}) }, asked)
          expect(refused.status).toBe(401)
          expect(await refused.json()).toEqual({ error: 'UNAUTHORIZED' })
        }
        expect(onHookQuestion).not.toHaveBeenCalled()
        // Said once a minute, as every unbound hook is; a caller without the token, which any local process can be, never.
        expect(said.mock.calls).toEqual([['[hooks] forged-s question refused · unbound'], ['[hooks] other-se question refused · unbound']])
      } finally { vi.useRealTimers() }
    })

    // The wait stays what it was: a question's words come only through this route.
    it('leaves the wait refusing a question', async () => {
      const onPersonWait = vi.fn()
      const { base, headers } = await start({ onPersonWait, resolveHookAgent: bound() })
      const { questions } = asked
      const refused = await fetch(`${base}/api/hook/wait`, { method: 'POST', headers,
        body: JSON.stringify({ engine: 'claude', sessionId: 'real-session', tmuxPane: '%1', hookEvent: 'PreToolUse', questions }) })
      await refusedAs(refused, 'invalid hook body')
      expect(onPersonWait).not.toHaveBeenCalled()
    })

    // A newer AskUserQuestion whose own words never come (past a bound, a post that failed) must not be joined with the
    // words of the one before it, which its dialog may repeat by number (`Yes`, `No`).
    it('drops the last question\'s words at the wait of a newer AskUserQuestion', async () => {
      const onHookQuestion = vi.fn(), onPersonWait = vi.fn()
      const { base, headers } = await start({ onHookQuestion, onPersonWait, resolveHookAgent: bound() })
      const wait = (extra: Record<string, unknown>) => fetch(`${base}/api/hook/wait`, { method: 'POST', headers,
        body: JSON.stringify({ engine: 'claude', sessionId: 'real-session', tmuxPane: '%1', callerPid: 123, ...extra }) })
      // Claude Code's PermissionRequest of the same dialog comes after its question post, and keeps the words; so does a
      // wait on anything else.
      for (const extra of [{ hookEvent: 'PermissionRequest', toolName: 'AskUserQuestion' }, { hookEvent: 'PreToolUse', toolName: 'Bash' },
        { hookEvent: 'Elicitation' }]) expect((await wait(extra)).status).toBe(200)
      expect(onHookQuestion).not.toHaveBeenCalled()
      expect((await wait({ hookEvent: 'PreToolUse', toolName: 'AskUserQuestion' })).status).toBe(200)
      expect(onHookQuestion).toHaveBeenCalledExactlyOnceWith({ sessionId: 'real-session', questions: [] })
      expect(onPersonWait).toHaveBeenCalledTimes(4)
    })

    // On a busy machine the daemon answers the wait after the hook's 500 ms, and the hook then posts the words anyway
    // (hook/notify.mjs): they arrive while their own wait still asks who sent it. Taken first, its drop took them.
    it('takes a question\'s words after its own call\'s wait still running', async () => {
      const onHookQuestion = vi.fn()
      const agent = bound()
      let release!: () => void
      const slow = new Promise<void>((resolve) => { release = resolve })
      let startAsking!: () => void
      const asking = new Promise<void>((resolve) => { startAsking = resolve })
      const resolveHookAgent = vi.fn(async () => {
        if (resolveHookAgent.mock.calls.length === 1) { startAsking(); await slow }
        return agent()
      })
      const peer = slowPeer()
      const { base, headers } = await start({ onHookQuestion, resolveHookAgent }, { peerAccount: peer.peerAccount })
      const call = { ...headers, 'x-harness-hook-delivery-id': '1a8d4f62-7c3e-4b9a-9d21-5e6f7a8b9c0d' }
      const wait = fetch(`${base}/api/hook/wait`, { method: 'POST', headers: call,
        body: JSON.stringify({ engine: 'claude', sessionId: 'real-session', tmuxPane: '%1', callerPid: 123, hookEvent: 'PreToolUse', toolName: 'AskUserQuestion' }) })
      // Who sent it is answered only once the test waits on the handler itself, so no clock bounds that wait.
      peer.release()
      await asking
      // The question's body read whole by the route, and a turn of the loop for all it does next, before the wait goes on.
      const read = new Promise<void>((resolve) => server!.once('request', (req: import('http').IncomingMessage) => req.once('end', resolve)))
      const question = ask(base, call, asked)
      await read
      await new Promise((resolve) => setImmediate(resolve))
      release()
      expect((await wait).status).toBe(200)
      expect((await question).status).toBe(200)
      expect(onHookQuestion.mock.calls).toEqual([[{ sessionId: 'real-session', questions: [] }], [{ sessionId: 'real-session', questions: asked.questions }]])
    })
  })

  // Codex asks without stopping its turn (request_user_input_async), and its PostToolUse posts the call's questions here
  // with the call's id (#5520): the same opening as Claude Code's, to the same bounds, and refused without the words.
  describe('a Codex question queued while it works (#5520)', () => {
    const codex = { engine: 'codex', sessionId: 'codex-session', agentId: 'agent-1', runtimes: [], processIdentity: null } as unknown as RegisteredSession
    const questions = [{ question: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL'] },
      { question: 'Ship it today?', options: ['Yes', 'No'] }]
    const queued = { engine: 'codex', sessionId: 'codex-session', tmuxPane: '%1', callerPid: 123, callId: 'c1', questions }
    const ask = (base: string, headers: Record<string, string>, body: unknown) =>
      fetch(`${base}/api/hook/question`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) })
    const boundCodex = () => {
      vi.spyOn(registry, 'bySession').mockReturnValue(codex)
      vi.spyOn(registry, 'byAgent').mockReturnValue(codex)
      return vi.fn(async () => codex)
    }

    it('takes a call\'s questions with its call id, in order, after its session\'s admission, and hands them on', async () => {
      const onQueuedQuestion = vi.fn(), onHookQuestion = vi.fn()
      const resolveHookAgent = boundCodex()
      const { base, headers } = await start({ onQueuedQuestion, onHookQuestion, resolveHookAgent })
      const taken = await ask(base, headers, queued)
      expect(taken.status).toBe(200)
      expect(await taken.json()).toEqual({ ok: true })
      expect(resolveHookAgent).toHaveBeenCalledOnce()
      expect(onQueuedQuestion).toHaveBeenCalledExactlyOnceWith({ sessionId: 'codex-session', callId: 'c1', questions })
      // From a Harness pty host pane, named by its hint alone; a call id of the most units it takes.
      const { tmuxPane: _pane, ...paneless } = queued
      const callId = 'c'.repeat(128)
      expect((await ask(base, headers, { ...paneless, callId, runtimeHints: [{ backend: 'ptyhost', instance: 'p1', paneId: '%3' }] })).status).toBe(200)
      expect(onQueuedQuestion).toHaveBeenLastCalledWith({ sessionId: 'codex-session', callId, questions })
      expect(onHookQuestion).not.toHaveBeenCalled()
    })

    it('refuses every other shape, naming the refusal without the words', async () => {
      const onQueuedQuestion = vi.fn(), onHookQuestion = vi.fn()
      const resolveHookAgent = boundCodex()
      const { base, headers } = await start({ onQueuedQuestion, onHookQuestion, resolveHookAgent })
      const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { callId: _callId, ...callless } = queued
      const [first] = questions
      const invalid = [
        // Codex only with its call's id, a line of 1 to 128 units; Claude Code never with one.
        callless, { ...queued, callId: undefined }, { ...queued, callId: '' }, { ...queued, callId: 7 }, { ...queued, callId: ['c1'] },
        { ...queued, callId: 'c1\nc2' }, { ...queued, callId: ' c1' }, { ...queued, callId: 'c1\u001b' }, { ...queued, callId: 'c'.repeat(129) },
        { ...queued, engine: 'claude' }, { ...queued, engine: 'cursor' },
        // The questions held to Claude Code's bounds and shape.
        { ...queued, questions: [...questions, ...questions, first] }, { ...queued, questions: [{ question: 'Q', options: ['a'.repeat(201)] }] },
        { ...queued, questions: [] }, { ...queued, questions: [{ title: first.question, options: first.options }] },
        { ...queued, questions: [{ ...first, options: first.options.map((label) => ({ label })) }] },
        // A wait's other fields, and the hook's own.
        { ...queued, toolName: 'request_user_input_async' }, { ...queued, hookEvent: 'PostToolUse' }, { ...queued, input: {} },
      ].map((shape) => JSON.stringify(shape))
      for (const body of invalid) {
        const refused = await ask(base, headers, body)
        expect(refused.status).toBe(400)
        expect(await refused.json()).toEqual({ error: 'invalid hook question' })
      }
      // Past the body's limit, as Claude Code's is: a good post padded with JSON's own white space.
      const text = JSON.stringify(queued)
      const past = await ask(base, headers, `${text.slice(0, -1)}${' '.repeat(49_153 - Buffer.byteLength(text))}}`)
      expect(past.status).toBe(400)
      expect(await past.json()).toEqual({ error: 'bad json' })
      expect(onQueuedQuestion).not.toHaveBeenCalled()
      expect(onHookQuestion).not.toHaveBeenCalled()
      expect(resolveHookAgent).not.toHaveBeenCalled()
      expect(said.mock.calls).toEqual([...invalid.map(() => ['[hooks] question refused · invalid']), ['[hooks] question refused · bad json']])
    })

    it('a Codex post for a session bound to another engine is unbound', async () => {
      const onQueuedQuestion = vi.fn(), onHookQuestion = vi.fn()
      // real-session is a Claude Code session's.
      const { base, headers } = await start({ onQueuedQuestion, onHookQuestion, resolveHookAgent: bound() })
      const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const refused = await ask(base, headers, { ...queued, sessionId: 'real-session' })
      expect(refused.status).toBe(403)
      expect(await refused.json()).toEqual({ error: 'UNBOUND_HOOK' })
      expect(onQueuedQuestion).not.toHaveBeenCalled()
      expect(onHookQuestion).not.toHaveBeenCalled()
      expect(said.mock.calls).toEqual([['[hooks] real-ses question refused · unbound']])
    })

    it('waits behind the session\'s hooks still running, as Claude\'s question post does', async () => {
      let handOn!: () => void
      const handedOn = new Promise<void>((resolve) => { handOn = resolve })
      const onQueuedQuestion = vi.fn(() => handOn()), onTurnStop = vi.fn()
      // Unbound while its prompt is admitted, which waits on its process until the test lets it go.
      let boundNow: RegisteredSession | undefined
      vi.spyOn(registry, 'bySession').mockImplementation(() => boundNow)
      vi.spyOn(registry, 'byAgent').mockReturnValue(codex)
      let admit!: () => void
      const admitting = new Promise<void>((resolve) => { admit = resolve })
      let startAdmitting!: () => void
      const admissionAsked = new Promise<void>((resolve) => { startAdmitting = resolve })
      const resolveHookAgent = vi.fn(async ({ onWait }: { onWait?: () => void }) => {
        if (!onWait) return codex
        startAdmitting()
        await admitting
        return null
      })
      const peer = slowPeer()
      const { base, headers } = await start({ onQueuedQuestion, onTurnStop, resolveHookAgent }, { peerAccount: peer.peerAccount })
      const hook = { engine: 'codex', sessionId: 'codex-session', tmuxPane: '%1', callerPid: 123 }
      const prompt = fetch(`${base}/api/hook/session-start`, { method: 'POST', headers, body: JSON.stringify({ ...hook, hookEvent: 'UserPromptSubmit' }) })
      // Who sent it is answered only once the test waits on the admission itself, so no clock bounds that wait.
      peer.release()
      try {
        await admissionAsked
        expect(resolveHookAgent).toHaveBeenCalledOnce()
        // A Stop of the session waits behind that admission, and the question behind the Stop.
        const stop = await fetch(`${base}/api/hook/turn-stop`, { method: 'POST', headers, body: JSON.stringify(hook) })
        expect(await stop.json()).toEqual({ pending: true })
        const held = await ask(base, headers, queued)
        expect(held.status).toBe(200)
        expect(await held.json()).toEqual({ pending: true })
        expect(onQueuedQuestion).not.toHaveBeenCalled()
        boundNow = codex
      } finally {
        // Let go on a failed step too: the server closes only once the prompt is answered.
        admit()
        await prompt
      }
      await handedOn
      expect(onQueuedQuestion).toHaveBeenCalledExactlyOnceWith({ sessionId: 'codex-session', callId: 'c1', questions })
      expect(onTurnStop).toHaveBeenCalledOnce()
      expect(onTurnStop.mock.invocationCallOrder[0]).toBeLessThan(onQueuedQuestion.mock.invocationCallOrder[0]!)
    })
  })

  it('answers a proxied control-plane read whose handler throws, instead of hanging it', async () => {
    // The handler is a void-discarded async: a throw used to be an unhandledRejection and a request
    // with no response, which the desktop app reported 30s later as its own receive timeout.
    const { base } = await start({ onMachinesList: async () => { throw new TypeError('fetch failed') } })
    const response = await fetch(`${base}/api/machines`)
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ success: false, error: { code: 'PROXY_FAILED', message: 'fetch failed' } })
  })

  it('hands a route a service answers on as it came, and writes its answer and the headers it declares', async () => {
    const heard: unknown[] = []
    const onServiceRoute = vi.fn((path: string, request: DoorRequest, localOk: boolean) => (path === '/api/auth/me' || path === '/api/desk/ops'
      ? (async () => {
        heard.push({ path, method: request.method, target: request.target, localOk, ...(request.method === 'GET' ? {} : { body: await request.readBody(4) }) })
        return { status: 504, body: { success: false, error: { code: 'BACKEND_TIMEOUT', message: 'slow' } }, headers: { 'x-harness-usage-vocabulary': '10' } }
      })()
      : null))
    const { base } = await start({ onServiceRoute })
    const response = await fetch(`${base}/api/auth/me?fresh=1`)
    expect(response.status).toBe(504)
    expect(response.headers.get('x-harness-usage-vocabulary')).toBe('10')
    expect(await response.json()).toEqual({ success: false, error: { code: 'BACKEND_TIMEOUT', message: 'slow' } })
    // A write's body as text, read up to its route's bound (past it, empty), and whether it carries the local header.
    await fetch(`${base}/api/desk/ops`, { method: 'POST', headers: { 'x-adapter-local': '1' }, body: '{}' })
    await fetch(`${base}/api/desk/ops`, { method: 'POST', body: '{"ops":[]}' })
    expect(heard).toEqual([
      { path: '/api/auth/me', method: 'GET', target: '/api/auth/me?fresh=1', localOk: false },
      { path: '/api/desk/ops', method: 'POST', target: '/api/desk/ops', localOk: true, body: '{}' },
      { path: '/api/desk/ops', method: 'POST', target: '/api/desk/ops', localOk: false, body: '' },
    ])
    // No service answers it: the door's own 404.
    const missing = await fetch(`${base}/api/nowhere`, { method: 'POST', body: '{}' })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'not found' })
    // A path open without the credential (a hook's), asked without it, never reaches a service.
    onServiceRoute.mockClear()
    expect((await realFetch(`${base}/api/hook/unknown`, { method: 'POST', body: '{}' })).status).toBe(404)
    expect(onServiceRoute).not.toHaveBeenCalled()
  })
})

// The hook says the gateway and the Codex home of its own environment in two headers (hook/notify.mjs): a daemon that
// does not read a header ignores it, where it refuses a body with a field it does not list.
describe('what a hook says of its own environment', () => {
  const GATEWAY = 'x-harness-hook-gateway', HOME = 'x-harness-hook-codex-home'

  it.each([
    [{ [GATEWAY]: 'ori' }, { gateway: 'ori' }, []],
    [{ [GATEWAY]: 'none' }, { gateway: null }, []],
    [{}, {}, []],
    [{ [GATEWAY]: 'vendor' }, {}, [GATEWAY]],
    [{ [GATEWAY]: 'ori, none' }, {}, [GATEWAY]],
    [{ [HOME]: '/home/u/.codex-work' }, { codexHome: '/home/u/.codex-work' }, []],
    [{ [HOME]: encodeURIComponent('/home/nguyễn/.codex work') }, { codexHome: '/home/nguyễn/.codex work' }, []],
    [{ [HOME]: encodeURIComponent(`/${'あ'.repeat(1023)}`) }, { codexHome: `/${'あ'.repeat(1023)}` }, []],
    [{ [HOME]: 'relative/home' }, {}, [HOME]],
    [{ [HOME]: `/${'x'.repeat(1024)}` }, {}, [HOME]],
    [{ [HOME]: '/bad%0Ahome' }, {}, [HOME]],
    [{ [HOME]: '/cut%E0%A4%A' }, {}, [HOME]],
    [{ [HOME]: '' }, {}, [HOME]],
  ])('%j is taken as %j, refusing %j', (headers, taken, refused) => {
    expect(hookFacts({ headers }, 'linux')).toEqual({ ...taken, refused })
  })

  // A home on a share or a device would have the core open another computer's folder on every registration
  // (cli/AGENTS.md rule 4): on Windows only a drive's path is taken, as agent_create takes one.
  it.each([
    ['C:\\Users\\u\\.codex-work', { codexHome: 'C:\\Users\\u\\.codex-work' }, []],
    ['\\\\host\\share\\.codex', {}, [HOME]],
    ['//host/share/.codex', {}, [HOME]],
    ['\\\\?\\C:\\x', {}, [HOME]],
    ['\\foo', {}, [HOME]],
    ['/foo', {}, [HOME]],
  ])('on Windows the home %j is taken as %j, refusing %j', (home, taken, refused) => {
    expect(hookFacts({ headers: { [HOME]: encodeURIComponent(home) } }, 'win32')).toEqual({ ...taken, refused })
  })

  /** A session-start from the pane of a live agent of `engine`, which registers: `registry.register` is spied and
   *  answers `result`. */
  async function registering(engine: 'claude' | 'codex', result: Record<string, unknown> = {}) {
    const agent = { engine, sessionId: '', agentId: `${engine}-agent`, active: true,
      runtimes: [{ backend: 'tmux', paneId: '%1' }], primaryRuntimeKey: 'tmux\u0000%1',
      processIdentity: { pid: 4242, startMarker: 'fixture', executable: `<${engine}>` } } as RegisteredSession
    vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    const register = vi.spyOn(registry, 'register')
      .mockResolvedValue({ entry: agent, isNew: true, evicted: null, rebound: null, orphaned: null, ...result })
    const { base, headers } = await start({ resolveHookAgent: async () => agent })
    const post = (extra: Record<string, string>) => fetch(`${base}/api/hook/session-start`, {
      method: 'POST', headers: { ...headers, ...extra },
      body: JSON.stringify({ engine, sessionId: 'session-1', tmuxPane: '%1', hookEvent: 'SessionStart' }),
    })
    return { register, post }
  }

  it('registers with the facts it took, and names a refused header without its value', async () => {
    const logged = (['log', 'warn', 'error', 'info', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => {}))
    const { register, post } = await registering('claude')
    // What the start said (the dial's prompts are off with no Unix socket, as here) is not this request's.
    vi.mocked(console.warn).mockClear()
    const registered = called(register)
    expect((await post({ [GATEWAY]: 'vendor', [HOME]: 'secret/place' })).status).toBe(200)
    await registered
    expect(register).toHaveBeenCalledOnce()
    expect(register.mock.calls[0][0]).not.toHaveProperty('gateway')
    expect(register.mock.calls[0][0]).not.toHaveProperty('codexHome')
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ['[hooks] session- SessionStart header refused · x-harness-hook-gateway'],
      ['[hooks] session- SessionStart header refused · x-harness-hook-codex-home'],
    ])
    expect(JSON.stringify(logged.flatMap(spy => spy.mock.calls))).not.toMatch(/vendor|secret/)
  })

  it('registers with the gateway it took', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { register, post } = await registering('claude')
    const registered = called(register)
    await post({ [GATEWAY]: 'ori' })
    await registered
    expect(register).toHaveBeenCalledOnce()
    expect(register.mock.calls[0][0]).toMatchObject({ gateway: 'ori' })
  })

  it('takes the longest home a hook sends', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const home = `/${'あ'.repeat(1023)}`
    expect(Buffer.byteLength(encodeURIComponent(home))).toBe(9_210)
    const { register, post } = await registering('codex')
    const registered = called(register)
    expect((await post({ [HOME]: encodeURIComponent(home) })).status).toBe(200)
    await registered
    expect(register).toHaveBeenCalledOnce()
    expect(register.mock.calls[0][0]).toMatchObject({ codexHome: home })
  })

  it('names a home the registration refused, without its value', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { register, post } = await registering('codex', { refusedHome: true })
    const refusal = '[hooks] session- SessionStart header refused · x-harness-hook-codex-home'
    const registered = called(register), refused = called(warn, (line) => line === refusal)
    await post({ [HOME]: '/home/u/.codex-work' })
    await registered
    expect(register).toHaveBeenCalledOnce()
    await refused
    expect(warn).toHaveBeenCalledWith(refusal)
    expect(JSON.stringify(warn.mock.calls)).not.toContain('codex-work')
  })

  it('reads neither on another route', async () => {
    const onTurnStop = vi.fn(), onSessionEnd = vi.fn()
    const agent = { engine: 'claude', sessionId: 'real-session', agentId: 'agent-1', runtimes: [], processIdentity: null } as unknown as RegisteredSession
    vi.spyOn(registry, 'bySession').mockReturnValue(agent)
    vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { base, headers } = await start({ onTurnStop, onSessionEnd, resolveHookAgent: async () => agent })
    // The start's own line (no Unix socket here) is not these requests'.
    warn.mockClear()
    for (const path of ['/api/hook/turn-stop', '/api/hook/session-end']) {
      const send = async (extra: Record<string, string>) => {
        const response = await fetch(`${base}${path}`, { method: 'POST', headers: { ...headers, ...extra },
          body: JSON.stringify({ engine: 'claude', sessionId: 'real-session', tmuxPane: '%1', callerPid: 123 }) })
        return [response.status, await response.json()]
      }
      expect(await send({ [GATEWAY]: 'vendor', [HOME]: 'secret/place' })).toEqual(await send({}))
    }
    expect(onTurnStop).toHaveBeenCalledTimes(2)
    // The same but for when each reached the daemon.
    const [first, second] = onTurnStop.mock.calls.map(([stop]) => ({ ...stop, arrivedAt: undefined }))
    expect(first).toEqual(second)
    expect(onSessionEnd).toHaveBeenCalledTimes(2)
    expect(onSessionEnd.mock.calls[0]).toEqual(onSessionEnd.mock.calls[1])
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([{ gateway: 'ori' }, { codexHome: '/x' }])('a body that names them is refused as before: %j', async (field) => {
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent })
    const response = await fetch(`${base}/api/hook/session-start`, {
      method: 'POST', headers, body: JSON.stringify({ engine: 'claude', sessionId: 'session-1', tmuxPane: '%1', ...field }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid hook body' })
    expect(resolveHookAgent).not.toHaveBeenCalled()
  })

  // The daemon a later hook will meet as the older one.
  it('ignores a header it does not read', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { register, post } = await registering('claude')
    const first = called(register)
    await post({})
    await first
    expect(register).toHaveBeenCalledOnce()
    const second = called(register, () => true, 2)
    await post({ 'X-Harness-Hook-Next': '1' })
    await second
    expect(register).toHaveBeenCalledTimes(2)
    expect(register.mock.calls[1][0]).toEqual(register.mock.calls[0][0])
    expect(register.mock.calls[0][1]?.current).toBeTypeOf('function')
    expect(register.mock.calls[1][1]).toEqual({ ...register.mock.calls[0][1], current: expect.any(Function) })
  })
})

// Real Codex 0.177.4 names a resumed rollout \\?\C:\…, and the admission refused it (#6111): the daemon takes a hook's
// path in its plain form before every check, so each check, the length limit too, runs on the spelling that is stored.
describe("a hook's long Windows path (#6111)", () => {
  afterEach(() => { host.win32 = false })

  /** A plain drive path of exactly [length] characters. */
  const plainOf = (length: number) => {
    const head = `C:\\${`${'x'.repeat(99)}\\`.repeat(Math.floor((length - 20) / 100))}`
    return `${head}${'y'.repeat(length - head.length - 6)}.jsonl`
  }

  /** A Codex session-start naming [transcriptPath], from the pane of a live agent, as "a held hook is logged by its
   *  hold's code" sets it up: `registry.register` is spied and resolves. */
  async function sessionStart(transcriptPath: unknown) {
    vi.spyOn(engineHooks.codex, 'admit').mockReturnValue({ accepted: true })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const agent = { engine: 'codex', sessionId: '', agentId: 'codex-agent', active: true,
      runtimes: [{ backend: 'tmux', paneId: '%41' }], primaryRuntimeKey: 'tmux\u0000%41',
      processIdentity: { pid: 4242, startMarker: 'fixture', executable: '<codex>' } } as RegisteredSession
    vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    const register = vi.spyOn(registry, 'register')
      .mockResolvedValue({ entry: agent, isNew: true, evicted: null, rebound: null, orphaned: null })
    const { base, headers } = await start({ resolveHookAgent: async () => agent })
    const registered = called(register)
    const response = await fetch(`${base}/api/hook/session-start`, { method: 'POST', headers,
      body: JSON.stringify({ engine: 'codex', sessionId: 'session-1', tmuxPane: '%41', hookEvent: 'SessionStart', transcriptPath }) })
    return { register, registered, response }
  }

  /** The path [register] was given. */
  const registeredPath = (register: MockInstance<typeof registry.register>) => register.mock.calls[0]?.[0].transcriptPath

  it('takes a Codex rollout named \\\\?\\C:\\ in its plain form', async () => {
    host.win32 = true
    const { register, registered, response } = await sessionStart('\\\\?\\C:\\Users\\a\\.codex\\sessions\\t.jsonl')
    expect(response.status).toBe(200)
    await registered
    expect(registeredPath(register)).toBe('C:\\Users\\a\\.codex\\sessions\\t.jsonl')
  })

  it.each([
    '\\\\?\\UNC\\server\\share\\x',
    '\\\\?\\C:\\a\\..\\t.jsonl',
    '\\\\?\\GLOBALROOT\\Device\\x\\t.jsonl',
  ])('passes %j on as written, for the checks after it to refuse as today', async (path) => {
    host.win32 = true
    const { register, registered } = await sessionStart(path)
    await registered
    expect(registeredPath(register)).toBe(path)
  })

  it('runs the length limit on the plain form', async () => {
    host.win32 = true
    const longest = plainOf(4_096)
    expect(longest).toHaveLength(4_096)
    const { register, registered, response } = await sessionStart(`\\\\?\\${longest}`)
    expect(response.status).toBe(200)
    await registered
    expect(registeredPath(register)).toBe(longest)
    server?.close()

    const observedPath = plainOf(1_024)
    expect(observedPath).toHaveLength(1_024)
    const onObserved = vi.fn((body: unknown) => parseObservedHook(body) ? 'ok' as const : 'invalid' as const)
    const { base, headers } = await start({ onObserved })
    const observed = await fetch(`${base}/api/hook/observed`, { method: 'POST', headers, body: JSON.stringify({
      engine: 'codex', sessionId: 'session-1', event: 'turn-stop', callerPid: 123, hostHints: {}, transcriptPath: `\\\\?\\${observedPath}` }) })
    expect(observed.status).toBe(200)
    expect(onObserved).toHaveBeenCalledWith(expect.objectContaining({ transcriptPath: observedPath }))
  })

  it('gives a turn-stop and an observed event the plain path', async () => {
    host.win32 = true
    const onTurnStop = vi.fn(), onObserved = vi.fn(() => 'ok' as const)
    const agent = { engine: 'claude', sessionId: 'real-session', agentId: 'agent-1', runtimes: [], processIdentity: null } as unknown as RegisteredSession
    vi.spyOn(registry, 'bySession').mockReturnValue(agent)
    vi.spyOn(registry, 'byAgent').mockReturnValue(agent)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { base, headers } = await start({ onTurnStop, onObserved, resolveHookAgent: async () => agent })
    const written = '\\\\?\\C:\\Users\\a\\.claude\\projects\\p\\real-session.jsonl'
    const plain = 'C:\\Users\\a\\.claude\\projects\\p\\real-session.jsonl'
    expect((await fetch(`${base}/api/hook/turn-stop`, { method: 'POST', headers,
      body: JSON.stringify({ engine: 'claude', sessionId: 'real-session', tmuxPane: '%1', callerPid: 123, transcriptPath: written }) })).status).toBe(200)
    expect(onTurnStop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'real-session', transcriptPath: plain }))
    expect((await fetch(`${base}/api/hook/observed`, { method: 'POST', headers,
      body: JSON.stringify({ engine: 'claude', sessionId: 'real-session', transcriptPath: written }) })).status).toBe(200)
    expect(onObserved).toHaveBeenCalledWith({ engine: 'claude', sessionId: 'real-session', transcriptPath: plain })
  })

  it('leaves a transcriptPath that is no string as it came', async () => {
    host.win32 = true
    const taken = await sessionStart(null)
    expect(taken.response.status).toBe(200)
    await taken.registered
    server?.close()
    vi.restoreAllMocks()
    const refused = await sessionStart(7)
    expect(refused.response.status).toBe(400)
    expect(await refused.response.json()).toEqual({ error: 'invalid hook body' })
    expect(refused.register).not.toHaveBeenCalled()
  })

  it('keeps every path as written off Windows', async () => {
    const written = '\\\\?\\C:\\Users\\a\\.codex\\sessions\\t.jsonl'
    const { register, registered } = await sessionStart(written)
    await registered
    expect(registeredPath(register)).toBe(written)
  })
})

// Hermes 0.22+ runs every session's hooks in one shared gateway, so a hook names the gateway's pane: on DESKTOP-0TFH0OJ
// (2026-11-09) `p2-0.5.80:%2002`, the first Hermes pane, for a conversation typed in `%2005`. The pane a session was
// opened from is frozen with its policy in Hermes' store, from the client's `terminal.client_env_passthrough` names.
describe('a Hermes hook from its shared gateway', () => {
  const FC = 'local-fc37402fa0f9bc03c97ab45ce86220a06510ce9e8fced80fb9ed2a39324ce67a'
  const DESKTOP = 'local-d199d58e8da30774bce4db24f350f2c05b7142a62dc92ed6df8f4d68a85eb6fd'
  const GATEWAY_PANE = { backend: 'ptyhost', instance: 'p2-0.5.80', paneId: '%2002' }
  /** Hermes 0.22.7's two tables, as much of them as is read: the session's row and its frozen policy, [pad] beside it. */
  const store = (rows: Array<[string, Record<string, string> | null, string?]>) => {
    const { DatabaseSync } = (process as unknown as { getBuiltinModule(name: string): unknown }).getBuiltinModule('node:sqlite') as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void }
    }
    mkdirSync(env.HERMES_HOME, { recursive: true })
    rmSync(join(env.HERMES_HOME, 'state.db'), { force: true })
    const db = new DatabaseSync(join(env.HERMES_HOME, 'state.db'))
    const quote = (text: string) => `'${text.replaceAll('\'', '\'\'')}'`
    db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT); CREATE TABLE state_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      ${rows.map(([id, clientEnv, pad]) => `INSERT INTO sessions VALUES (${quote(id)}, 'local');
        INSERT INTO state_meta VALUES (${quote(`gateway.local_policy.v1:${id}`)},
          ${quote(JSON.stringify({ session_id: id, policy: { client_env_json: clientEnv && JSON.stringify(clientEnv), source: 'cli' }, pad }))});`).join('\n')}`)
    db.close()
  }
  const hook = (base: string, headers: Record<string, string>, sessionId: string) => fetch(`${base}/api/hook/session-start`, {
    method: 'POST', headers, body: JSON.stringify({ engine: 'hermes', sessionId, hookEvent: 'on_session_start', runtimeHints: [GATEWAY_PANE], callerPid: 500 }),
  })
  /** The table as the core reads it: the hook's process 500 under the gateway, or under a pane's own Hermes. */
  const viaGateway = async () => [
    { pid: 23704, parentPid: 24240, startMarker: 'm', executable: '', args: 'python.exe -m hermes_cli.main --profile default gateway run --quiet --idle-exit' },
    { pid: 500, parentPid: 23704, startMarker: 'm', executable: '', args: 'cmd.exe /c node notify.mjs --engine hermes' },
  ]
  const ownPane = async () => [{ pid: 500, parentPid: 24240, startMarker: 'm', executable: '', args: 'node notify.mjs' }]

  it('is resolved by the pane its session was opened from, that pane alone the evidence', async () => {
    store([[FC, { HARNESS_PANE: 'p2-0.5.80:%2005', PATH: 'C:\\Windows' }]])
    const resolveHookAgent = vi.fn(async () => null)
    const readProcessTable = vi.fn(viaGateway)
    const { base, headers } = await start({ resolveHookAgent, readProcessTable })
    expect((await hook(base, headers, FC)).status).toBe(200)
    expect(readProcessTable).toHaveBeenCalledWith('hermes', expect.any(Function))
    expect(resolveHookAgent).toHaveBeenCalledWith({
      engine: 'hermes', tmuxPane: undefined, runtimeHints: [{ backend: 'ptyhost', instance: 'p2-0.5.80', paneId: '%2005' }],
      callerPid: 500, bySessionPane: true, onWait: expect.any(Function), onTableWait: expect.any(Function),
    })
  })

  // #6395: the gateway check's wait for the table and the resolution's after it end within one 20 s.
  it('hands the resolution when its gateway check began to wait for the table', async () => {
    store([[FC, { HARNESS_PANE: 'p2-0.5.80:%2005' }]])
    const resolveHookAgent = vi.fn(async () => null)
    let began = NaN
    const readProcessTable = vi.fn(async (_engine: string, onTableWait: () => void) => {
      began = performance.now()
      onTableWait()
      return viaGateway()
    })
    const { base, headers } = await start({ resolveHookAgent, readProcessTable })
    expect((await hook(base, headers, FC)).status).toBe(202)
    await vi.waitFor(() => expect(resolveHookAgent).toHaveBeenCalledOnce())
    const { tableWaitBegan } = (resolveHookAgent.mock.calls[0] as unknown as [{ tableWaitBegan?: number }])[0]
    expect(tableWaitBegan).toBeGreaterThanOrEqual(began)
    expect(tableWaitBegan).toBeLessThanOrEqual(performance.now())
  })

  it('is ignored, and says why, when its session names no pane (the Desktop app\'s, or a plain terminal\'s)', async () => {
    store([[DESKTOP, null]])
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent, readProcessTable: viaGateway })
    const response = await hook(base, headers, DESKTOP)
    expect(await response.json()).toEqual({ ignored: true, reason: 'hermes_gateway_session_has_no_pane' })
    expect(resolveHookAgent).not.toHaveBeenCalled()
  })

  // The read's value limit is its 1 MiB reply cap (#5291): the guard skips a larger policy instead of loading it,
  // so the session has no pane, as one whose policy names none, and the read never fails.
  it('is ignored, and says why, when its session\'s frozen policy is past 1 MiB, never reading it', async () => {
    store([[FC, { HARNESS_PANE: 'p2-0.5.80:%2005' }, 'p'.repeat(1 << 20)]])
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent, readProcessTable: viaGateway })
    const response = await hook(base, headers, FC)
    expect(await response.json()).toEqual({ ignored: true, reason: 'hermes_gateway_session_has_no_pane' })
    expect(resolveHookAgent).not.toHaveBeenCalled()
    expect(log.mock.calls.map(args => args.join(' ')).filter(line => line.includes('session pane unreadable'))).toEqual([])
  })

  it('ignores a Hermes hook as process_table_unread when its table stays unread, never judging it by the gateway\'s pane', async () => {
    store([[FC, { HARNESS_PANE: 'p2-0.5.80:%2005' }]])
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent, readProcessTable: async () => 'unread' as const })
    const response = await hook(base, headers, FC)
    expect(await response.json()).toEqual({ ignored: true, reason: 'process_table_unread' })
    expect(resolveHookAgent).not.toHaveBeenCalled()
  })

  it('leaves a hook its pane\'s own Hermes ran as it came (Hermes 0.21 and older)', async () => {
    const resolveHookAgent = vi.fn(async () => null)
    const { base, headers } = await start({ resolveHookAgent, readProcessTable: ownPane })
    await hook(base, headers, FC)
    expect(resolveHookAgent).toHaveBeenCalledWith(expect.objectContaining({ runtimeHints: [GATEWAY_PANE] }))
    expect(resolveHookAgent).toHaveBeenCalledWith(expect.not.objectContaining({ bySessionPane: true }))
  })
})

describe('the pane a Hermes client environment names', () => {
  it.each([
    ['a pty host pane', { HARNESS_PANE: 'p2-0.5.80:%2005' }, { backend: 'ptyhost', instance: 'p2-0.5.80', paneId: '%2005' }],
    ['a tmux pane, ahead of a pty host pane it runs in', { TMUX_PANE: '%7', HARNESS_PANE: 'p2:%1' }, { backend: 'tmux', paneId: '%7' }],
    ['nothing for no pane', { PATH: '/bin' }, null],
    ['nothing for a malformed tmux pane', { TMUX_PANE: '7' }, null],
    ['nothing for a malformed pty host pane', { HARNESS_PANE: '%2005' }, null],
  ])('%s', (_name, clientEnv, pane) => {
    expect(clientEnvPane(JSON.stringify(clientEnv))).toEqual(pane)
  })

  it.each([[null], [''], ['not json'], ['[]'], [42]])('nothing for a stored value that is not a map: %s', (value) => {
    expect(clientEnvPane(value)).toBeNull()
  })
})

describe('account Experimental settings proxy', () => {
  it('reads through the account proxy and guards writes with the local header', async () => {
    const snapshot = { accountId: 'owner', revision: 0, features: { focus_bar_creature: false, share_button: false } }
    const write = vi.fn(async (body: unknown) => ({ status: 200, body: { success: true, data: { ...snapshot, echo: body } } }))
    const { base } = await start({ onExperimentalRead: async () => ({ status: 200, body: { success: true, data: snapshot } }), onExperimentalWrite: write })
    expect((await (await fetch(`${base}/api/experimental-settings`)).json())).toEqual({ success: true, data: snapshot })
    const body = { accountId: 'owner', feature: 'share_button', enabled: true }
    expect((await fetch(`${base}/api/experimental-settings`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status).toBe(403)
    expect(write).not.toHaveBeenCalled()
    const saved = await fetch(`${base}/api/experimental-settings`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-adapter-local': '1' }, body: JSON.stringify(body) })
    expect(saved.status).toBe(200)
    expect(write).toHaveBeenCalledExactlyOnceWith(body)
    expect((await fetch(`${base}/api/experimental-settings`, { method: 'PATCH', headers: { 'x-adapter-local': '1' }, body: '{bad' })).status).toBe(400)
  })
})

describe('what the person lets agents do', () => {
  it('reads the agents\' settings as this computer keeps them, and writes a change through, guarded by the local header', async () => {
    // The account's experiments (core/experiments.ts `createAgentSettingsSync` answers both): every one off by default.
    const off = { agentsStartAgents: false, pullRequestLine: false, agentMessages: false, signedIn: true }
    const writes: unknown[] = []
    const { base } = await start({
      onAgentSettingsRead: async () => ({ status: 200, body: off }),
      onAgentSettingsWrite: async (body) => { writes.push(body); return { status: 200, body: { ...off, ...(body as object) } } },
    })
    const patch = (body: string, local = true) => fetch(`${base}/api/agent-settings`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...(local ? { 'x-adapter-local': '1' } : {}) }, body })
    expect(await (await fetch(`${base}/api/agent-settings`)).json()).toEqual(off)
    expect((await patch('{"agentMessages":true}', false)).status).toBe(403)
    expect(await (await patch('{"agentMessages":true}')).json()).toEqual({ ...off, agentMessages: true })
    expect((await patch('{bad')).status).toBe(400)
    expect(writes).toEqual([{ agentMessages: true }])
  })

  it('answers UNAVAILABLE without a handler', async () => {
    const { base } = await start({})
    expect((await fetch(`${base}/api/agent-settings`)).status).toBe(503)
    expect((await fetch(`${base}/api/agent-settings`, { method: 'PATCH', headers: { 'x-adapter-local': '1' }, body: '{}' })).status).toBe(503)
  })
})

describe('optional feature routes are absent from core', () => {
  it.each(['/api/zoo', '/api/zoo/ops', '/api/hook/memory-context', '/api/hook/memory-emitted', '/api/hook/opencode-memory-runtime'])(
    'does not handle %s or consult account metadata', async path => {
      const me = vi.fn(async () => ({ status: 200, body: {} }))
      const { base } = await start({ onServiceRoute: (route) => (route === '/api/auth/me' ? me() : null) })
      const response = await fetch(`${base}${path}`, {
        method: path === '/api/zoo' ? 'GET' : 'POST', headers: { 'x-adapter-local': '1' }, body: path === '/api/zoo' ? undefined : '{}',
      })
      expect(response.status).toBe(404)
      expect(me).not.toHaveBeenCalled()
    },
  )
})

describe('knownTranscriptFor', () => {
  const sessionId = 'eae0ba40-3d0a-4340-9dd5-0a56ecbc080c'
  const root = mkdtempSync(join(tmpdir(), 'hook-transcript-'))
  const known = join(root, 'openharness', `${sessionId}.jsonl`)
  const announced = join(root, 'openharness-cli', `${sessionId}.jsonl`)
  mkdirSync(join(root, 'openharness'))
  writeFileSync(known, '{}\n')
  const row = { sessionId, transcriptPath: known } as RegisteredSession
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('takes the resumed row\'s transcript when Claude Code announced one under the wrong project dir', () => {
    expect(knownTranscriptFor({ engine: 'claude', sessionId, transcriptPath: announced }, row)).toBe(known)
  })

  it('keeps an announced transcript that exists', () => {
    expect(knownTranscriptFor({ engine: 'claude', sessionId, transcriptPath: known }, { ...row, transcriptPath: join(root, 'other.jsonl') })).toBe(known)
  })

  it('retains a failed native correction as unavailable evidence', () => {
    const lookup = vi.spyOn(engineHooks.claude, 'transcriptFor')
      .mockImplementationOnce(() => { throw new Error('lookup failed') })
      .mockImplementationOnce(() => { throw 'lookup failed again' })
    try {
      expect(() => knownTranscriptFor({ sessionId, transcriptPath: announced }, row)).toThrow()
      expect(() => knownTranscriptFor({ sessionId, transcriptPath: announced }, row)).toThrow()
    } finally { lookup.mockRestore() }
  })

  describe('with a home pending', () => {
    const homeA = join(root, 'home-a'), homeB = join(root, 'home-b')
    const fileIn = (home: string, project = 'openharness') => join(home, 'projects', project, `${sessionId}.jsonl`)
    const moving = (transcriptPath: string, pending: string): RegisteredSession => ({ engine: 'claude', sessionId, claudeHome: homeA, transcriptPath,
      launch: { state: 'ready', home: { home: homeB, transcriptPath: pending } } }) as RegisteredSession
    const said = (home: string, of = sessionId) => ({ engine: 'claude' as const, sessionId: of, transcriptPath: fileIn(home, 'openharness-cli') })
    for (const home of [homeA, homeB]) { mkdirSync(dirname(fileIn(home)), { recursive: true }); writeFileSync(fileIn(home), '{}\n') }

    it.each([['the new home', homeB], ['the home it had', homeA]])('takes the file the row knows in the home the announced one is in: %s', (_what, home) => {
      expect(knownTranscriptFor(said(home), moving(fileIn(homeA), fileIn(homeB)))).toBe(fileIn(home))
    })

    it.each<[string, ReturnType<typeof said>, RegisteredSession]>([
      ['neither home', said(join(root, 'home-c')), moving(fileIn(homeA), fileIn(homeB))],
      ['another conversation', said(homeB, 'other-conversation'), moving(fileIn(homeA), fileIn(homeB))],
      ['a known file that is gone, never the other home\'s', said(homeB), moving(fileIn(homeA), fileIn(homeB, 'gone'))],
    ])('leaves the announcement alone for %s', (_case, body, row) => {
      expect(knownTranscriptFor(body, row)).toBe(body.transcriptPath)
    })
  })

  it.each<[string, Parameters<typeof knownTranscriptFor>[0], RegisteredSession | undefined]>([
    ['another conversation', { engine: 'claude', sessionId: 'other-conversation', transcriptPath: announced }, row],
    ['another engine', { engine: 'codex', sessionId, transcriptPath: announced }, row],
    ['a row whose file is not named by the conversation', { engine: 'claude', sessionId, transcriptPath: announced }, { ...row, transcriptPath: join(root, 'openharness', 'renamed.jsonl') }],
    ['a row whose file is gone', { engine: 'claude', sessionId, transcriptPath: announced }, { ...row, transcriptPath: join(root, 'gone', `${sessionId}.jsonl`) }],
    ['a row on its way to another home', { engine: 'claude', sessionId, transcriptPath: announced }, { ...row, launch: { state: 'ready', home: { home: root, transcriptPath: announced } } }],
    ['no row', { engine: 'claude', sessionId, transcriptPath: announced }, undefined],
    ['no announcement', { engine: 'claude', sessionId }, row],
    ['no conversation id', { engine: 'claude', transcriptPath: announced }, row],
  ])('leaves the announcement alone for %s', (_case, body, agent) => {
    expect(knownTranscriptFor(body, agent)).toBe(body.transcriptPath)
  })
})

describe('chooseHookAgent', () => {
  it('prefers caller ancestry, the evidence that cannot be guessed at', () => {
    expect(chooseHookAgent(['strong'], ['weak'], 'codex')).toEqual({ agent: 'strong', reason: 'ancestry' })
  })

  it('accepts the runtime alone when ancestry is unavailable and the pane is unambiguous', () => {
    // Cursor posts its hooks from outside the pane's process tree — on tmux and on Herdr alike — so
    // demanding ancestry rejected every hook it ever sent and no session bound. The pane is the proof:
    // the hook named a runtime, and that runtime carries exactly one agent of this engine.
    expect(chooseHookAgent([], ['only-agent-on-that-pane'], 'cursor')).toEqual({
      agent: 'only-agent-on-that-pane', reason: 'runtime',
    })
  })

  it('answers nothing rather than guessing', () => {
    expect(chooseHookAgent([], [], 'cursor')).toEqual({ agent: null, reason: 'none' })
    expect(chooseHookAgent([], ['a', 'b'], 'cursor')).toEqual({ agent: null, reason: 'ambiguous' })
    expect(chooseHookAgent(['a', 'b'], ['c'], 'cursor')).toEqual({ agent: null, reason: 'ambiguous' })
  })

  it.each(ENGINES.filter((engine) => engine !== 'cursor'))(
    'rejects a late %s hook when the pane now belongs to a replacement process',
    (engine) => {
      const replacement = { agentId: 'replacement-agent', sessionId: 'new-session' }
      expect(chooseHookAgent([], [replacement], engine)).toEqual({ agent: null, reason: 'none' })
      expect(chooseHookAgent([replacement], [replacement], engine))
        .toEqual({ agent: replacement, reason: 'ancestry' })
    },
  )
})

describe('/api/status', () => {
  it('serves whatever the daemon reports — including the pid the desktop uses to tell daemons apart', async () => {
    const { base } = await start({
      onStatus: () => ({ pid: process.pid, connected: false, restarting: false, discoveryReady: true }),
    })
    const response = await fetch(`${base}/api/status`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ pid: process.pid, connected: false, restarting: false, discoveryReady: true })
  })
})

describe('browser setup links are gone', () => {
  // They served the retired web client; the route that minted them must not come back.
  it('mints nothing at the old /api/e2ee/setup-link route', async () => {
    const { base } = await start()
    const response = await fetch(`${base}/api/e2ee/setup-link`, { method: 'POST', headers: { 'x-adapter-local': '1' } })
    expect(response.status).not.toBe(200)
    expect(await response.text()).not.toContain('setup=browser')
  })
})

describe('requests must name this server', () => {
  // A page that re-points its hostname at 127.0.0.1 is same-origin to this port; only its Host gives it away.
  async function send(base: string, method: string, path: string, headers: Record<string, string>): Promise<number> {
    const url = new URL(path, base)
    // This OS user's process: it shows the local credential, as every route but liveness wants over the port.
    const credentialed = { 'x-harness-local': readHookCredential(env.ADAPTER_DATA_DIR) ?? '', ...headers }
    return new Promise((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port: url.port, path: url.pathname, method, headers: credentialed }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      r.on('error', reject)
      r.end()
    })
  }

  it('refuses every route, reads included, when Host is not a loopback name for this port', async () => {
    const onStatus = vi.fn(() => ({ ok: true }))
    const { base } = await start({ onStatus })
    const evil = { host: 'rebind.evil.example:' + new URL(base).port }
    for (const [method, path, extra] of [
      ['GET', '/api/status', {}], ['GET', '/', {}], ['GET', '/api/machines', {}],
      ['POST', '/api/remote-password/set', { 'x-adapter-local': '1' }], ['POST', '/api/group/sync', { 'x-adapter-local': '1' }],
    ] as const) {
      expect(await send(base, method, path, { ...evil, ...extra }), `${method} ${path}`).toBe(403)
    }
    expect(onStatus).not.toHaveBeenCalled()
  })

  // Each is said at most once a minute, on a minute of its own: a pane whose binding went stale, refused every turn,
  // never hides a page refused for its Host, nor such a page the pane.
  it('says a refused Host in the same minute an unbound hook was said, and the other way round', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { base, headers } = await start()
    const evil = { host: 'rebind.evil.example:' + new URL(base).port }
    const unbound = () => fetch(`${base}/api/hook/wait`, { method: 'POST', headers,
      body: JSON.stringify({ engine: 'claude', sessionId: 'gone0001', tmuxPane: '%1', callerPid: 123 }) })
    expect((await unbound()).status).toBe(403)
    expect(await send(base, 'GET', '/api/status', evil)).toBe(403)
    expect(await send(base, 'GET', '/api/status', evil)).toBe(403)
    expect((await unbound()).status).toBe(403)
    expect(said.mock.calls.map(([line]) => String(line).split(' · ')[0]).filter(line => line.includes('refused'))).toEqual([
      '[hooks] gone0001 wait refused',
      '[hooks] refused GET (11 chars)',
    ])
  })

  it('serves no web dashboard: its page, log tail and stop button are gone', async () => {
    // Nothing opened the page (no app, website, script or the backend), and the web client that linked to
    // it retired with the browser setup links (#348). `harness stop` stops the daemon by its pid.
    const { base } = await start({ onStatus: () => ({ ok: true }) })
    for (const [method, path] of [['GET', '/'], ['GET', '/index.html'], ['GET', '/api/logs'], ['POST', '/api/stop']] as const) {
      expect(await send(base, method, path, { 'x-adapter-local': '1' }), `${method} ${path}`).toBe(404)
    }
  })

  it('answers every request even when its handler throws, instead of leaving the caller waiting', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let failing: 'read' | 'body' = 'read'
    const { base, headers } = await start({
      // A status that cannot be read, then one that cannot be written once its headers went out.
      onStatus: async () => { if (failing === 'read') throw new Error('status read failed'); return { n: 1n } },
      // A hook told "pending" before its resolution failed.
      resolveHookAgent: async ({ onWait }) => { onWait?.(); throw 'resolution failed after the answer' },
    })
    // Before the answer: a 500 the caller can act on, at once.
    const status = await fetch(`${base}/api/status`)
    expect(status.status).toBe(500)
    expect(await status.json()).toEqual({ error: 'INTERNAL' })
    // After the headers went out: the response is ended, not left open.
    failing = 'body'
    const unwritable = await fetch(`${base}/api/status`)
    expect(unwritable.status).toBe(200)
    expect(await unwritable.text()).toBe('')
    // After the response ended: nothing more to send, and nothing breaks.
    const failed = called(error, (line, kind) => line === '[hooks] POST failed:' && kind === 'string')
    const hook = await fetch(`${base}/api/hook/session-start`, {
      method: 'POST', headers, body: JSON.stringify({ engine: 'codex', tmuxPane: '%41', sessionId: '019fea92-e31a-7692-9c35-f616e9d458b7' }),
    })
    expect(hook.status).toBe(202)
    expect(await hook.json()).toMatchObject({ pending: false, retry: true })
    expect(error).toHaveBeenCalledWith('[hooks] GET failed:', 'Error')
    expect(error).toHaveBeenCalledWith('[hooks] GET failed:', 'TypeError')
    await failed
    expect(error).toHaveBeenCalledWith('[hooks] POST failed:', 'string')
    error.mockRestore()
  })

  it('serves a status that has to read before it answers', async () => {
    // A harness's `updatedAt` is when its conversation last moved, which is read from its transcript.
    const { base } = await start({ onStatus: async () => ({ sessions: [{ id: 'a', updatedAt: 42 }] }) })
    const res = await fetch(`${base}/api/status`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ sessions: [{ id: 'a', updatedAt: 42 }] })
  })

  it('still serves loopback names, and a page from the daemon\'s own origin', async () => {
    const { base } = await start({ onStatus: () => ({ ok: true }) })
    const port = new URL(base).port
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
      expect(await send(base, 'GET', '/api/status', { host }), host).toBe(200)
    }
    expect(await send(base, 'GET', '/api/status', { host: `localhost:${port}`, origin: `http://localhost:${port}` })).toBe(200)
    expect(await send(base, 'GET', '/api/status', { host: `127.0.0.1:${port}`, origin: 'http://evil.example' })).toBe(403)
  })
})

describe('the Wi-Fi device\'s routes at the door', () => {
  it('hands each on as it came once its checks pass, and writes the answer its service gave', async () => {
    const onServiceRoute = vi.fn((path: string, request: DoorRequest) => path === '/api/autonomous-device/nobody' ? null : (async () => {
      const body = request.method === 'GET' ? undefined : await request.readBody()
      return { status: 207, body: { path, request: { method: request.method, target: request.target, ...(body === undefined ? {} : { body }) } } }
    })())
    const { base } = await start({ onServiceRoute })
    const bearer = { authorization: `Bearer ${readHookCredential(env.ADAPTER_DATA_DIR)}` }
    // A read: its query goes with it, and no body.
    const read = await realFetch(`${base}/api/autonomous-device/status?all=true`, { headers: bearer })
    expect(read.status).toBe(207)
    expect(await read.json()).toEqual({ path: '/api/autonomous-device/status', request: { method: 'GET', target: '/api/autonomous-device/status?all=true' } })
    // A write: its body as text, whatever it holds, for its service to read.
    const write = await realFetch(`${base}/api/autonomous-device/revoke`, { method: 'POST', headers: bearer, body: 'not json' })
    expect(await write.json()).toEqual({ path: '/api/autonomous-device/revoke', request: { method: 'POST', target: '/api/autonomous-device/revoke', body: 'not json' } })
    // No service answers the path.
    const none = await realFetch(`${base}/api/autonomous-device/nobody`, { headers: bearer })
    expect(none.status).toBe(503)
    expect(await none.json()).toEqual({ error: { code: 'UNAVAILABLE', message: 'Autonomous device service unavailable' } })
    // The door's own refusal comes first: nothing is handed on.
    expect((await realFetch(`${base}/api/autonomous-device/status`)).status).toBe(403)
    expect(onServiceRoute).toHaveBeenCalledTimes(3)
  })

  it('answers 503 when no service is wired to answer them', async () => {
    const { base } = await start()
    const reply = await realFetch(`${base}/api/autonomous-device/status`, { headers: { authorization: `Bearer ${readHookCredential(env.ADAPTER_DATA_DIR)}` } })
    expect(reply.status).toBe(503)
  })
})

describe('the daemon socket', () => {
  function viaSocket(socketPath: string, method: string, path: string, headers: Record<string, string> = {}): Promise<number> {
    return new Promise((resolve, reject) => {
      const r = request({ socketPath, path, method, headers }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      r.on('error', reject)
      r.end()
    })
  }

  it('serves the same routes with no loopback Host, and keeps every other guard', async () => {
    const dir = mkdtempSync('/tmp/hsock-')
    const socketPath = join(dir, 'daemon.sock')
    const onStatus = vi.fn(() => ({ ok: true }))
    const onServiceRoute = vi.fn(() => Promise.resolve({ status: 200, body: { ok: true } }))
    const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn(), onStatus, onServiceRoute }, { socketPath })
    server = started.server
    try {
      expect(started.localSocket?.path).toBe(socketPath)
      // Node sends `Host: localhost` without a port over a socket — refused on TCP, fine here.
      expect(await viaSocket(socketPath, 'GET', '/api/status')).toBe(200)
      expect(await viaSocket(socketPath, 'GET', '/api/status', { host: 'rebind.evil.example' })).toBe(200)
      expect(onStatus).toHaveBeenCalledTimes(2)
      // The device routes ask for a loopback PEER; a socket peer has no address and is let in.
      const bearer = { authorization: `Bearer ${readHookCredential(env.ADAPTER_DATA_DIR)}` }
      expect(await viaSocket(socketPath, 'GET', '/api/autonomous-device/status', bearer)).toBe(200)
      expect(await viaSocket(socketPath, 'GET', '/api/autonomous-device/status')).toBe(403)
      expect(onServiceRoute).toHaveBeenCalledTimes(1)
      // Mutations still need the CSRF header, hooks still need their credential.
      expect(await viaSocket(socketPath, 'PATCH', '/api/agent-settings')).toBe(403)
      expect(await viaSocket(socketPath, 'POST', '/api/hook/session-start')).not.toBe(200)
      // The TCP port is untouched: a foreign Host is still refused there.
      const port = (started.server.address() as { port: number }).port
      const tcp = await new Promise<number>((resolve, reject) => {
        const r = request({ host: '127.0.0.1', port, path: '/api/status', headers: { host: 'rebind.evil.example' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
        r.on('error', reject)
        r.end()
      })
      expect(tcp).toBe(403)
    } finally {
      await started.localSocket?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('says which requests came over the socket, for a route only the socket may ask (the phone\'s sign-in code)', async () => {
    const dir = mkdtempSync('/tmp/hsock-')
    const socketPath = join(dir, 'daemon.sock')
    const onServiceRoute = vi.fn((_path: string, _request: DoorRequest, _localOk: boolean, socket: boolean) => Promise.resolve({ status: socket ? 200 : 403, body: {} }))
    const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn(), onServiceRoute }, { socketPath, peerAccount: async () => true })
    server = started.server
    try {
      const local = { 'x-adapter-local': '1' }
      expect(await viaSocket(socketPath, 'POST', '/api/auth/handoff', local)).toBe(200)
      const port = (started.server.address() as { port: number }).port
      // Over the port: refused without the local credential before any route, and not the socket with it.
      const tcp = await fetch(`http://127.0.0.1:${port}/api/auth/handoff`, { method: 'POST', headers: local })
      expect(tcp.status).toBe(401)
      const credential = readHookCredential(env.ADAPTER_DATA_DIR) ?? ''
      const credentialed = await fetch(`http://127.0.0.1:${port}/api/auth/handoff`, { method: 'POST', headers: { ...local, 'x-harness-local': credential } })
      expect(credentialed.status).toBe(403)
      expect(onServiceRoute.mock.calls.map(([path, , localOk, socket]) => [path, localOk, socket])).toEqual([['/api/auth/handoff', true, true], ['/api/auth/handoff', true, false]])
    } finally {
      await started.localSocket?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('takes `harness stop` over the trusted endpoint only — never on the loopback port', async () => {
    const dir = mkdtempSync('/tmp/hsock-')
    const socketPath = join(dir, 'daemon.sock')
    const onDaemonStop = vi.fn(async () => ({ status: 202, body: { ok: true } }))
    const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn(), onDaemonStop }, { socketPath, peerAccount: async () => true })
    server = started.server
    try {
      const local = { 'x-adapter-local': '1' }
      expect(await viaSocket(socketPath, 'POST', '/api/daemon/stop', local)).toBe(202)
      expect(await viaSocket(socketPath, 'POST', '/api/daemon/stop')).toBe(403)
      const port = (started.server.address() as { port: number }).port
      const tcp = await fetch(`http://127.0.0.1:${port}/api/daemon/stop`, { method: 'POST', headers: local })
      expect(tcp.status).toBe(401)
      const credential = readHookCredential(env.ADAPTER_DATA_DIR) ?? ''
      const credentialed = await fetch(`http://127.0.0.1:${port}/api/daemon/stop`, { method: 'POST', headers: { ...local, 'x-harness-local': credential } })
      expect(credentialed.status).toBe(403)
      expect(onDaemonStop).toHaveBeenCalledTimes(1)
    } finally {
      await started.localSocket?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('has no `harness stop` route where no handler is given: a Mac or Linux core, unchanged', async () => {
    const dir = mkdtempSync('/tmp/hsock-')
    const socketPath = join(dir, 'daemon.sock')
    const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn() }, { socketPath })
    server = started.server
    try {
      expect(await viaSocket(socketPath, 'POST', '/api/daemon/stop', { 'x-adapter-local': '1' })).toBe(404)
    } finally {
      await started.localSocket?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('over the Windows pipe, serves only requests that prove the token, and trusts those', async () => {
    const dir = mkdtempSync('/tmp/hsock-')
    const socketPath = join(dir, `harness-${randomBytes(16).toString('hex')}`)
    const token = randomBytes(32)
    const onServiceRoute = vi.fn((_path: string, _request: DoorRequest, _localOk: boolean, socket: boolean) => Promise.resolve({ status: socket ? 200 : 403, body: {} }))
    const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn(), onServiceRoute }, { socketPath, pipeToken: token })
    server = started.server
    try {
      const local = { 'x-adapter-local': '1' }
      // The route a Unix socket's file mode guards: here the token is what lets it through.
      expect((await pipeRequest({ pipe: socketPath, token }, { method: 'POST', path: '/api/auth/handoff', headers: local })).status).toBe(200)
      expect(await viaSocket(socketPath, 'POST', '/api/auth/handoff', local)).toBe(401)
      expect(onServiceRoute).toHaveBeenCalledTimes(1)
    } finally {
      await started.localSocket?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the socket\'s line names no path and is not read as the port', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = mkdtempSync('/tmp/sentinel-')
    const socketPath = join(dir, 'daemon.sock')
    const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn() }, { socketPath })
    server = started.server
    try {
      expect(started.localSocket?.path).toBe(socketPath)
      const output = log.mock.calls.map((call) => call.map(String).join(' ') + '\n').join('')
      expect(output).not.toContain('sentinel')
      expect(output).toContain('[hooks] listening on the private socket\n')
      expect(listeningPort(output)).toBe(started.port)
    } finally {
      await started.localSocket?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('starts on TCP alone when the socket cannot be opened, and says why by the failure\'s kind, with no path', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const dir = mkdtempSync('/tmp/hsock-')
    const blocked = join(dir, 'daemon.sock')
    writeFileSync(blocked, 'not a socket')
    const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn() }, { socketPath: blocked })
    server = started.server
    expect(started.localSocket).toBeNull()
    expect(started.port).toBeGreaterThan(0)
    // The claim refuses a file that is no socket in words that name its path: only the kind is logged.
    expect(warn.mock.calls.filter(([line]) => String(line).startsWith('[hooks] local socket'))).toEqual([['[hooks] local socket unavailable · Error']])
    rmSync(dir, { recursive: true, force: true })
  })

  // The permission hook (deviceClaude/asked.ts) and the mod's voice poll post over the socket only: without one, this line is
  // why the dial shows no waiting prompt and takes no voice.
  it('says once, with no path, that the dial\'s waiting prompts and voice are off where it has no Unix socket', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const said = () => warn.mock.calls.filter(([line]) => String(line).includes('the dial\'s waiting prompts'))
    const dir = mkdtempSync('/tmp/hsock-')
    const blocked = join(dir, 'daemon.sock')
    writeFileSync(blocked, 'not a socket')
    try {
      for (const socketPath of [null, blocked]) {
        const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn() }, { socketPath })
        await new Promise<void>((resolve) => started.server.close(() => resolve()))
        expect(said()).toEqual([['[hooks] the dial\'s waiting prompts and voice from the Claude Code plugin are off: no Unix socket']])
        warn.mockClear()
      }
      const socketPath = join(dir, 'open.sock')
      const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn() }, { socketPath })
      await started.localSocket?.close()
      await new Promise<void>((resolve) => started.server.close(() => resolve()))
      expect(started.localSocket?.path).toBe(socketPath)
      expect(said()).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

it.each(['/api/hook/session-end', '/api/hook/turn-start', '/api/hook/tool-start', '/api/hook/turn-stop', '/api/hook/wait', '/api/hook/subagent'])(
  'refuses a binding changed during process resolution on %s', async path => {
    const row = { engine: 'claude', sessionId: 'race-session', agentId: 'race-agent', runtimes: [], processIdentity: null,
      evidenceRevision: 1 } as unknown as RegisteredSession
    vi.spyOn(registry, 'bySession').mockReturnValue(row)
    vi.spyOn(registry, 'byAgent').mockReturnValue(row)
    const mutation = vi.fn()
    const { base, headers } = await start({ onSessionEnd: mutation, onTurnStart: mutation, onToolStart: mutation, onTurnStop: mutation,
      onPersonWait: mutation, onSubagent: mutation,
      resolveHookAgent: async () => { await Promise.resolve(); row.evidenceRevision = 2; return row } })
    const response = await fetch(`${base}${path}`, { method: 'POST', headers,
      body: JSON.stringify({ engine: 'claude', sessionId: row.sessionId, tmuxPane: '%1', callerPid: 4242,
        toolUseId: 'fixture-tool', toolName: 'Task', hookEvent: 'SubagentStart' }) })
    expect(response.status).toBe(403)
    expect(mutation).not.toHaveBeenCalled()
  },
)

describe('audit H1: what a secret heard on the daemon\'s port can do', () => {
  const call = (port: number, path: string, headers: Record<string, string>, method = 'GET') =>
    fetch(`http://127.0.0.1:${port}${path}`, { method, headers, ...(method === 'POST' ? { body: '{}' } : {}) })

  const serve = async (peerAccount: () => Promise<boolean | 'unanswered'>) => {
    const started = await startHookServer(0, {
      onRegistered: vi.fn(), onSessionEnd: vi.fn(), onStatus: async () => ({ supported: true, secretDetail: 'x' }),
      onServiceRoute: () => Promise.resolve({ status: 200, body: { ok: true } }),
    }, { peerAccount })
    return { port: started.port, close: () => new Promise<void>((resolve) => { started.server.closeAllConnections(); started.server.close(() => resolve()) }) }
  }
  const credential = () => readFileSync(join(env.ADAPTER_DATA_DIR, 'hook-credential'), 'utf8').trim()
  const hookToken = () => readFileSync(join(env.ADAPTER_DATA_DIR, 'hook-token'), 'utf8').trim()

  it('the credential opens nothing for a caller of another account', async () => {
    const asked = vi.fn(async () => false)
    const { port, close } = await serve(asked)
    try {
      const secret = credential()
      expect((await call(port, '/api/machines', { 'X-Harness-Local': secret })).status).toBe(401)
      expect((await call(port, '/api/machines', { Authorization: `Bearer ${secret}` })).status).toBe(401)
      expect(await (await call(port, '/api/status', { 'X-Harness-Local': secret })).json()).not.toHaveProperty('secretDetail')
      expect((await call(port, '/api/autonomous-device/status', { Authorization: `Bearer ${secret}` })).status).toBe(403)
      expect(asked).toHaveBeenCalled()
    } finally { await close() }
  })

  it('the credential works for a caller of this account', async () => {
    const { port, close } = await serve(async () => true)
    try {
      expect(await (await call(port, '/api/status', { 'X-Harness-Local': credential() })).json()).toHaveProperty('secretDetail')
      expect((await call(port, '/api/autonomous-device/status', { Authorization: `Bearer ${credential()}` })).status).toBe(200)
    } finally { await close() }
  })

  // A lookup that gave no answer is not kept on the socket (lib/peerAccount.ts): both checks asking it waited a slow lsof out twice.
  it('asks who is calling once for a request whose hook token and credential both match', async () => {
    const asked = vi.fn(async () => true)
    const { port, close } = await serve(asked)
    try {
      expect((await call(port, '/api/hook/session-start', { 'x-harness-hook-token': credential(), 'X-Harness-Local': credential() }, 'POST')).status).not.toBe(401)
      expect(asked).toHaveBeenCalledOnce()
    } finally { await close() }
  })

  // Decided 2026-11-11: a lookup that gave no answer in time is not a refusal. The client is told to ask again.
  it('answers a secret whose caller could not be looked up in time with a retryable 503, and health and status as before', async () => {
    const { port, close } = await serve(async () => 'unanswered')
    try {
      for (const [path, headers, method] of [['/api/machines', { 'X-Harness-Local': credential() }, 'GET'],
        ['/api/hook/session-start', { 'x-harness-hook-token': hookToken() }, 'POST'], ['/api/autonomous-device/status', { Authorization: `Bearer ${credential()}` }, 'GET']] as const) {
        const reply = await call(port, path, headers, method)
        expect(reply.status, path).toBe(503)
        expect(reply.headers.get('retry-after')).toBe('1')
        expect(await reply.json()).toMatchObject({ error: 'PEER_LOOKUP_UNANSWERED' })
      }
      expect((await call(port, '/api/health', { 'X-Harness-Local': credential() })).status).toBe(200)
      // A status probe still finds the daemon there: its public status, as without the credential.
      expect(await (await call(port, '/api/status', { 'X-Harness-Local': credential() })).json()).not.toHaveProperty('secretDetail')
    } finally { await close() }
  })

  it('a wrong credential never makes the daemon ask who is calling', async () => {
    const asked = vi.fn(async () => true)
    const { port, close } = await serve(asked)
    try {
      expect((await call(port, '/api/machines', { 'X-Harness-Local': 'w'.repeat(43) })).status).toBe(401)
      expect(asked).not.toHaveBeenCalled()
    } finally { await close() }
  })

  it('the hook token opens the hook routes and nothing else', async () => {
    const { port, close } = await serve(async () => true)
    try {
      const token = hookToken()
      expect(token).not.toBe(credential())
      expect((await call(port, '/api/hook/session-start', { 'x-harness-hook-token': token }, 'POST')).status).not.toBe(401)
      const shown: Array<Record<string, string>> = [{ 'X-Harness-Local': token }, { Authorization: `Bearer ${token}` }, { 'x-harness-hook-token': token }]
      for (const headers of shown) {
        expect((await call(port, '/api/machines', headers)).status).toBe(401)
        expect(await (await call(port, '/api/status', headers)).json()).not.toHaveProperty('secretDetail')
        expect((await call(port, '/api/autonomous-device/status', headers)).status).toBe(403)
      }
    } finally { await close() }
  })

  it('a hook token or credential opens no hook route for a caller of another account', async () => {
    const { port, close } = await serve(async () => false)
    try {
      for (const secret of [hookToken(), credential()]) {
        expect((await call(port, '/api/hook/session-start', { 'x-harness-hook-token': secret }, 'POST')).status).toBe(401)
        expect((await call(port, '/api/hook/session-end', { 'x-harness-hook-token': secret }, 'POST')).status).toBe(401)
      }
    } finally { await close() }
  })

  it('an engine plugin loaded before the hook token keeps reporting with the credential', async () => {
    const { port, close } = await serve(async () => true)
    try {
      expect((await call(port, '/api/hook/session-start', { 'x-harness-hook-token': credential() }, 'POST')).status).not.toBe(401)
    } finally { await close() }
  })
})

describe('the loopback port wants this OS user\'s local credential', () => {
  // Another OS user's process reaches 127.0.0.1 too — a guest's harness running as its own user
  // (docs/plans/2026-10-19-guest-machine-sharing-plan.md). Only this user can read the 0600 credential.
  const raw = (port: number, method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      })
      r.on('error', reject)
      r.end()
    })

  it('refuses every route without it, takes it by header or bearer, and leaves liveness and the hook routes alone', async () => {
    const onMachinesList = vi.fn(async () => ({ status: 200, body: { success: true, data: { machines: [] } } }))
    const started = await startHookServer(0, {
      onRegistered: vi.fn(), onSessionEnd: vi.fn(), onMachinesList,
      onStatus: () => ({ version: '9.9.9', pid: 42, corePid: 43, computerId: 'c1', machineId: 'm1', dataDir: '/secret/data', signedIn: true, localWs: { path: '/api/local-ws' }, localSocket: null }),
    } as Partial<HookServerHandlers> as HookServerHandlers, { peerAccount: async () => true })
    server = started.server
    const port = started.port
    const credential = readHookCredential(env.ADAPTER_DATA_DIR)!
    // Without it: the account's routes, reads and writes alike, are refused.
    for (const [method, path] of [['GET', '/api/machines'], ['GET', '/api/pairs'], ['POST', '/api/revoke-all'], ['GET', '/api/agent-settings'], ['GET', '/nowhere']] as const) {
      const answer = await raw(port, method, path, { 'x-adapter-local': '1' })
      expect(answer.status, `${method} ${path}`).toBe(401)
      expect(JSON.parse(answer.body)).toEqual({ error: 'LOCAL_CREDENTIAL_REQUIRED' })
    }
    // A wrong one is no better.
    expect((await raw(port, 'GET', '/api/machines', { 'x-harness-local': 'x'.repeat(43) })).status).toBe(401)
    // With it, by its header or as a bearer.
    expect((await raw(port, 'GET', '/api/machines', { 'x-harness-local': credential })).status).toBe(200)
    expect((await raw(port, 'GET', '/api/machines', { authorization: `Bearer ${credential}` })).status).toBe(200)
    expect(onMachinesList).toHaveBeenCalledTimes(2)
    // Liveness answers anyone; the status, only who the daemon is and where its socket is.
    expect((await raw(port, 'GET', '/api/health')).status).toBe(200)
    const open = await raw(port, 'GET', '/api/status')
    expect(open.status).toBe(200)
    expect(JSON.parse(open.body)).toEqual({ credentialRequired: true, version: '9.9.9', pid: 42, corePid: 43, computerId: 'c1', localWs: { path: '/api/local-ws' }, localSocket: null })
    const whole = JSON.parse((await raw(port, 'GET', '/api/status', { 'x-harness-local': credential })).body)
    expect(whole).toMatchObject({ machineId: 'm1', dataDir: '/secret/data', signedIn: true })
    // A hook route keeps its own token: refused for want of it, not of the local credential.
    const hook = await raw(port, 'POST', '/api/hook/session-end')
    expect(hook.status).toBe(401)
    expect(JSON.parse(hook.body)).toEqual({ error: 'UNAUTHORIZED' })
  })

  const viaSocket = (socketPath: string, method: string, path: string): Promise<number> =>
    new Promise((resolve, reject) => {
      const r = request({ socketPath, path, method }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      r.on('error', reject)
      r.end()
    })

  it('takes nothing over the daemon\'s own socket', async () => {
    const dir = mkdtempSync('/tmp/hsock-')
    const socketPath = join(dir, 'daemon.sock')
    const onMachinesList = vi.fn(async () => ({ status: 200, body: { success: true, data: { machines: [] } } }))
    const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn(), onMachinesList } as Partial<HookServerHandlers> as HookServerHandlers, { socketPath })
    server = started.server
    try {
      expect(await viaSocket(socketPath, 'GET', '/api/machines')).toBe(200)
      expect(onMachinesList).toHaveBeenCalledTimes(1)
    } finally {
      await started.localSocket?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
