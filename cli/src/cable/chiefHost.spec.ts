import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../lib/registry.js'
import { DaemonCableHost, type CableHostWiring } from './cableHost.js'
import { chiefProvision, configuredChief } from './chief.js'
import { askCodex } from './chiefCodex.js'
import { rewardWorker } from './chiefLearning.js'
import { lookupSessions } from './chiefLookup.js'
import { openProject, readThread } from './chiefThreads.js'
import { observedAgentId } from './hosts/observed.js'
import { HostRegistry } from './hosts/registry.js'
import type { HostAgent } from './hosts/types.js'
import type { NeedRow } from './needs.js'

// Keep the real policy, relay parser and host callbacks. No engine, daemon lookup or training process.
vi.mock('./chiefCodex.js', async original => ({
  ...await original<typeof import('./chiefCodex.js')>(), askCodex: vi.fn(),
}))
vi.mock('./chiefLookup.js', async original => ({ ...await original<typeof import('./chiefLookup.js')>(), lookupSessions: vi.fn() }))
// The paired Pro also starts background thread reads when it gets a roster.
vi.mock('./chiefThreads.js', async original => ({
  ...await original<typeof import('./chiefThreads.js')>(), readThread: vi.fn(), openProject: vi.fn(),
}))
vi.mock('./chiefLearning.js', async original => ({
  ...await original<typeof import('./chiefLearning.js')>(), rewardWorker: vi.fn(),
}))

const mac = '02:00:00:00:00:ab'
const key = 'Lamp_' + 'x'.repeat(32)
const ready = JSON.stringify({ answer: 'Ready.' })
let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'chief-host-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  expect(homedir()).toBe(home)
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unexpected network request'))
})

afterEach(() => {
  try {
    expect(fetch).not.toHaveBeenCalled()
    expect(openProject).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetAllMocks()
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  }
})

function provision(overrides: Record<string, unknown> = {}) {
  const root = join(home, '.config', 'harness')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  writeFileSync(join(root, 'pro-relay.key'), JSON.stringify({ mac, key, ...overrides }), { mode: 0o600 })
}

function session(agentId = 'worker'): RegisteredSession {
  return {
    schemaVersion: 2, active: true, agentId, sessionId: 'session-' + agentId, engine: 'codex',
    boundAt: 1, transcriptPath: null, projectDir: home, cwd: home, runtimes: [], primaryRuntimeKey: '',
    tmuxPane: '', source: null, title: 'Builder', model: null, cliVersion: null, processIdentity: null,
    registeredAt: 1, touchedAt: 1, lastHookAt: 42, lastTranscriptAt: 0,
  }
}

function setup(overrides: Partial<CableHostWiring> = {}) {
  const account = { id: 'first', signedIn: true }
  const wiring: CableHostWiring = {
    sessions: () => [session()], displayName: s => s.title ?? s.agentId,
    machineId: () => account.id, machineName: () => 'Desk', computerId: () => 'desk',
    signedIn: () => account.signedIn, log: vi.fn(), recent: () => [], recentAsks: () => [],
    sendTurn: vi.fn(), answer: vi.fn(), stopTurn: vi.fn(), ...overrides,
  }
  return { host: new DaemonCableHost(wiring), account, wiring }
}

function stalledRoster() {
  let release!: () => void
  const loading = new Promise<void>(resolve => { release = resolve })
  const refresh = vi.fn(async () => {}).mockReturnValueOnce(loading)
  return { ...setup({ refresh }), refresh, release }
}

const app = (id: string, fields: Partial<HostAgent> = {}): HostAgent => ({
  id, name: 'Designer', engine: 'claude', host: 'ghostty', app: 'ghostty', state: 'needs-you',
  lastActivityAt: 89, unseenDone: false, ...fields,
})

function attach(host: DaemonCableHost, agents: HostAgent[]) {
  host.setRegistry(new HostRegistry([host.harness, {
    id: 'observed', list: () => agents,
    capabilities: () => ({ status: true, voice: false, focus: false, answer: false }),
  }]))
}

const question = (id: string): NeedRow => ({
  id, agentId: 'app', engine: 'claude', kind: 'card', act: 'v', text: 'Which color?',
  where: 'Desk', takes: true, at: Date.now(),
})

describe('DaemonCableHost.chiefPolicy', () => {
  it('requires a valid provision, a machine and a positive sign-in before reading sessions', async () => {
    const sessions = vi.fn(() => [session()])
    const { host, account } = setup({ sessions })
    expect(await host.askChief('Missing provision')).toBeUndefined()
    for (const invalid of [{ mac: null }, { mac: 'unpaired' }, { key: 'short' }, { key: 'x'.repeat(1024) }]) {
      provision(invalid)
      expect(host.chiefPolicy()).toBeUndefined()
    }
    provision({ training: 'true' })
    expect(chiefProvision()).toEqual({ key, training: false })
    expect(setup({ signedIn: undefined }).host.chiefPolicy()).toBeUndefined()
    account.signedIn = false
    expect(await host.askChief('Signed out')).toBeUndefined()
    account.signedIn = true
    account.id = ''
    expect(await host.askChief('No owner')).toBeUndefined()
    expect(sessions).not.toHaveBeenCalled()
    expect(askCodex).not.toHaveBeenCalled()
    expect(rewardWorker).not.toHaveBeenCalled()
  })

  it('rejects a key wrapped in an array even when it coerces to a valid string', () => {
    provision({ key: [key] })
    expect(chiefProvision()).toBeUndefined()
  })

  it('reuses one policy per sign-in, closes each departing worker and restores only its owner’s preferences', () => {
    provision({ training: true })
    const first = { run: vi.fn(), close: vi.fn() }, second = { run: vi.fn(), close: vi.fn() }
    vi.mocked(rewardWorker).mockReturnValueOnce(first).mockReturnValueOnce(second)
    const { host, account } = setup()
    const policy = host.chiefPolicy()!
    policy.feedback('Remember that I prefer blue.')
    expect(host.chiefPolicy()).toBe(policy)
    expect(first.close).not.toHaveBeenCalled()
    account.id = 'second'
    expect(host.chiefPolicy()!.context().preferences).toEqual([])
    expect(first.close).toHaveBeenCalledOnce()
    account.signedIn = false
    expect(host.chiefPolicy()).toBeUndefined()
    expect(second.close).toHaveBeenCalledOnce()
    account.id = 'first'
    account.signedIn = true
    provision()
    const restored = host.chiefPolicy()!
    expect(restored).not.toBe(policy)
    expect(restored.context().preferences).toEqual(['I prefer blue'])
    expect(rewardWorker).toHaveBeenCalledTimes(2)
  })

  it('stops training after opt-out even when the signed-in owner stays the same', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 2, 1, 59))
    provision({ training: true })
    const run = vi.fn<ReturnType<typeof rewardWorker>['run']>().mockResolvedValue({ ok: true, promoted: true })
    vi.mocked(rewardWorker).mockReturnValue({ run, close: vi.fn() })
    const { host } = setup()
    host.chiefPolicy()
    expect(rewardWorker).toHaveBeenCalledOnce()
    provision({ training: false })
    expect(chiefProvision()?.training).toBe(false)
    const policy = host.chiefPolicy()!
    try {
      for (let i = 0; i < 12; i++) {
        policy.record('Correction', { prompt: 'Choice ' + i, chosen: 'Blue', rejected: 'Green' })
      }
      await vi.advanceTimersByTimeAsync(60_000)
      expect(run.mock.calls.map(([job]) => job.op)).toEqual([])
    } finally { policy.close() }
  })

  it.each(['sign-out', 'different owner', 'disabled'] as const)(
    'checks training consent at 2 a.m. even without another request after %s', async change => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(2026, 0, 2, 1, 59))
      provision({ training: true })
      const run = vi.fn(), close = vi.fn()
      vi.mocked(rewardWorker).mockReturnValueOnce({ run, close })
      const { host, account } = setup()
      const policy = host.chiefPolicy()!
      try {
        for (let i = 0; i < 12; i++)
          policy.record('Correction', { prompt: 'Choice ' + i, chosen: 'Blue', rejected: 'Green' })
        if (change === 'sign-out') account.signedIn = false
        if (change === 'different owner') account.id = 'second'
        if (change === 'disabled') provision({ training: false })
        await vi.advanceTimersByTimeAsync(60_000)
        expect(run).not.toHaveBeenCalled()
        expect(close).toHaveBeenCalledOnce()
      } finally { policy.close() }
    })

  it('reports a failed purge without its private details and closes the worker when provisioning is lost', async () => {
    vi.useFakeTimers()
    provision({ training: true })
    const run = vi.fn().mockRejectedValue(Error('private details')), close = vi.fn()
    vi.mocked(rewardWorker).mockReturnValue({ run, close })
    const { host, wiring } = setup()
    const policy = host.chiefPolicy()!
    policy.record('Correction', { prompt: 'When?', chosen: 'Now', rejected: 'Later' })
    policy.clear()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledExactlyOnceWith({ op: 'forget', owner: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(wiring.log).toHaveBeenCalledExactlyOnceWith('chief model removal pending · Error')
    provision({ key: 'removed' })
    expect(host.chiefPolicy()).toBeUndefined()
    expect(close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('pairs the Pro by MAC regardless of case and gives its lookup the live roster', async () => {
    provision()
    const { host } = setup()
    const port = {
      agents: () => host.playerLibrary('chief'), needs: () => [], freeGB: async () => 100,
      send: vi.fn(), frame: vi.fn(async () => false), audio: vi.fn(), log: vi.fn(),
    }
    expect(configuredChief('02:00:00:00:00:ac', port)).toBeUndefined()
    const chief = configuredChief(mac.toUpperCase(), port)!
    try {
      vi.mocked(readThread).mockResolvedValue([{ role: 'agent', text: 'Blue.' }])
      vi.mocked(lookupSessions).mockImplementation(async (_query, agents, _access, threads) =>
        threads!.forWorker(agents[0])[0].text)
      vi.mocked(askCodex).mockImplementation(async (_key, _system, _input, _signal, lookup) =>
        JSON.stringify({ answer: await lookup!('Builder') }))
      await chief.ask('Which color did we pick?')
      expect(vi.mocked(lookupSessions).mock.calls[0][1]).toMatchObject([{ id: 'worker', name: 'Builder' }])
      expect(port.frame).toHaveBeenCalledWith(expect.objectContaining({ t: 'chief.answer', text: 'Blue.' }))
      expect(port.send).not.toHaveBeenCalled()
    } finally { chief.close() }
  })
})

describe('DaemonCableHost.askChief', () => {
  beforeEach(() => {
    provision()
    vi.mocked(askCodex).mockResolvedValue(ready)
  })

  it('counts sessions across apps and names unreachable computers without waking an agent', async () => {
    const { host, wiring } = setup()
    attach(host, [app('designer')])
    vi.spyOn(host, 'listMachines').mockResolvedValue({ source: 'backend', machines: [
      { id: 'first', name: 'Desk', local: true, state: 'ready' },
      { id: 'remote', name: 'Studio', local: false, state: 'offline' },
      { id: 'third', name: 'Tablet', local: false, state: 'needs-link' },
    ] })
    expect(await host.askChief('Can you see all of my sessions?')).toBe('I see 2 sessions on 1 computer. 2 computers are unreachable.')
    expect(askCodex).not.toHaveBeenCalled()
    expect(lookupSessions).not.toHaveBeenCalled()
    expect(wiring.sendTurn).not.toHaveBeenCalled()
  })

  it('does not claim fleet coverage from the local roster or leak a count after sign-out', async () => {
    const { host, account } = setup()
    const list = vi.spyOn(host, 'listMachines').mockRejectedValueOnce(Error('private signal'))
    expect(await host.askChief('How many sessions can you see?')).toBe('I see 1 session on 1 computer. I can’t verify the rest.')
    list.mockImplementationOnce(async () => {
      account.signedIn = false
      return { source: 'backend', machines: [] }
    })
    expect(await host.askChief('How many agents do I have?')).toBeUndefined()
    expect(askCodex).not.toHaveBeenCalled()
  })

  it('only counts reachable registered sessions, reports the cutoff, and keeps the model out of it', async () => {
    const { host } = setup()
    const machine = { id: 'first', name: 'Desk', local: true, state: 'ready' as const }
    vi.spyOn(host, 'listMachines').mockResolvedValue({ source: 'backend', machines: [machine] })
    expect(await host.askChief('How many agents do you see?')).toBe('I see 1 session on 1 computer.')
    const sessions = vi.spyOn(host, 'playerLibrary')
    const person = { id: 'local', machineId: 'first', engine: 'codex', status: 'working' as const,
      name: 'Builder', lastActivityAt: null }
    sessions.mockResolvedValueOnce([person, { ...person, id: 'remote', machineId: 'other' }])
    expect(await host.askChief('How many sessions?')).toContain('I can’t verify the rest.')
    vi.mocked(host.listMachines).mockResolvedValue({ source: 'backend', machines: [machine,
      { ...machine, id: 'other', state: 'offline', local: false }] })
    sessions.mockResolvedValueOnce([person, { ...person, id: 'remote', machineId: 'other' }])
    expect(await host.askChief('Do you know about all my sessions?')).toBe('I see 1 session on 1 computer. 1 computer is unreachable.')
    sessions.mockResolvedValueOnce(Array.from({ length: 1001 }, (_, i) => ({ ...person, id: 's' + i })))
    expect(await host.askChief('How many sessions are there?')).toContain('first 1,000')
    expect(askCodex).not.toHaveBeenCalled()
  })

  it('uses the roster when the machine list stalls', async () => {
    vi.useFakeTimers()
    const { host } = setup()
    vi.spyOn(host, 'listMachines').mockReturnValueOnce(new Promise(() => {}))
    const answer = host.askChief('How many sessions are you tracking?')
    await vi.advanceTimersByTimeAsync(600)
    expect(await answer).toContain('I can’t verify the rest.')
    expect(askCodex).not.toHaveBeenCalled()
  })

  it('never calls a missing or offline report a completed project when the model is down', async () => {
    const { host } = setup()
    vi.mocked(askCodex).mockRejectedValue(Error('private reply'))
    expect(await host.askChief('How is Builder doing?')).toContain('couldn’t verify a recent report')
    vi.spyOn(host, 'playerLibrary').mockResolvedValueOnce([{
      id: 'worker', name: 'Builder', machineId: 'first', engine: 'codex', status: 'offline', lastActivityAt: null,
    }])
    expect(await host.askChief('How is Builder doing?')).toContain('can’t reach that project')
  })

  it('will not fetch fallback evidence if the model failed because the owner signed out', async () => {
    const recent = vi.fn(() => [{ recap: 'private answer', text: 'private report' }])
    const { host, account } = setup({ recent })
    vi.mocked(askCodex).mockImplementationOnce(async () => {
      account.signedIn = false
      throw Error('offline')
    })
    await expect(host.askChief('How is Builder doing?').catch(() => undefined)).resolves.toBeUndefined()
    expect(recent).not.toHaveBeenCalled()
  })

  it('answers from the selected tab, current action, reports and a live app question outside the player', async () => {
    const { host } = setup({
      needRows: scope => scope === 'walk' ? [question('one')] : [],
      activitySnapshot: async id => id === 'worker' ? { text: 'Running', action: 'Checking colors' } : null,
      recent: id => id === 'worker' ? [{ text: 'Palette ready' }] : [],
    })
    host.chiefPolicy()!.feedback('Remember that I prefer blue.')
    host.harness.noteCard('worker', 'processing')
    host.harness.update([{ id: 'stale', name: 'Old tile', machineId: 'first' }], 'first', new Map())
    host.setSwarms({ active: 'design', tiles: [], swarms: [
      { id: 'other', name: 'Other', agentIds: [], panes: 0 },
      { id: 'design', name: 'Design', agentIds: ['worker'], panes: 1 },
    ] })
    attach(host, [
      app('copy', { sessionId: 'session-worker', engine: 'codex' }),
      app('gone', { ended: true }), app('shell', { engine: 'PwSh' }), app('app'),
    ])
    expect((await host.playerLibrary()).map(a => a.id)).toEqual(['worker'])
    vi.mocked(askCodex).mockImplementation(async (credential, _system, input, signal, lookup) => {
      expect(credential).toBe(key)
      expect(JSON.parse(input)).toMatchObject({
        user: 'What changed? [private]', personal: { preferences: ['I prefer blue'] },
        workspace: {
          visible: 2, working: 1, waiting: [{ from: 'Designer', question: 'Which color?' }],
          team: [[1, 'Builder', 'working', 'codex', 1], [2, 'Designer', 'question', 'claude', 1]],
        },
      })
      const answer = await lookup!('this tab')
      expect(vi.mocked(lookupSessions).mock.calls[0][5]).toBe(signal)
      return JSON.stringify({ answer })
    })
    vi.mocked(lookupSessions).mockImplementation(async (query, agents, access, threads) => {
      expect(query).toBe('this tab')
      expect(threads).toBeUndefined()
      expect(agents[1]).toMatchObject({ id: 'app', machineId: 'first', lastActivityAt: 89 })
      const selected = access!.tabs().find(tab => tab.id === access!.selected())!
      const id = selected.agentIds![0]
      expect(await access!.update('missing')).toBeUndefined()
      const report = (await access!.reports(id))[0]
      return [selected.name, await access!.update(id), report.text].join('. ')
    })
    expect(await host.askChief('What changed?\n' + key)).toBe('Design. Checking colors. Palette ready')
    expect(rewardWorker).not.toHaveBeenCalled()
  })

  it.each([{ message: 'Go ahead' }, { to: [1] }, { watch: [1] }])('refuses a model action %j on a text turn', async action => {
    const { host, wiring } = setup()
    vi.mocked(askCodex).mockResolvedValue(JSON.stringify({ answer: 'Done.', ...action }))
    expect(await host.askChief('Status?')).toBe('Use the Pro to review and send.')
    expect(wiring.sendTurn).not.toHaveBeenCalled()
    expect(wiring.answer).not.toHaveBeenCalled()
    expect(host.chiefPolicy()!.view().history).toEqual([])
  })

  it('refuses overlap and discards a roster that spanned an owner switch before asking Codex', async () => {
    const { host, account, refresh, release } = stalledRoster()
    const pending = host.askChief('First')
    expect(await host.askChief('Concurrent')).toBeUndefined()
    expect(refresh).toHaveBeenCalledOnce()
    account.id = 'second'
    release()
    expect(await pending).toBeUndefined()
    expect(askCodex).not.toHaveBeenCalled()
    expect(await host.askChief('New owner')).toBe('Ready.')
  })

  it('drops an answer on sign-out while Codex is working, then accepts a fresh turn', async () => {
    const { host, account } = setup()
    const original = host.chiefPolicy()
    vi.mocked(askCodex).mockImplementationOnce(async () => {
      account.signedIn = false
      return ready
    })
    expect(await host.askChief('First')).toBeUndefined()
    account.signedIn = true
    expect(host.chiefPolicy()).not.toBe(original)
    expect(await host.askChief('After sign-in')).toBe('Ready.')
  })

  it.each(['before', 'during'])('drops tool data if the owner signs out %s the lookup', async when => {
    const { host, account } = setup()
    vi.mocked(lookupSessions).mockImplementation(async () => {
      account.signedIn = false
      return 'Previous owner’s project status'
    })
    vi.mocked(askCodex).mockImplementationOnce(async (_key, _system, _input, _signal, lookup) => {
      if (when === 'before') account.signedIn = false
      expect(await lookup!('Builder')).toBe('')
      return ready
    })
    expect(await host.askChief('Status?')).toBeUndefined()
    expect(askCodex).toHaveBeenCalledOnce()
    expect(lookupSessions).toHaveBeenCalledTimes(when === 'before' ? 0 : 1)
  })

  it('stops an in-flight model from reading reports after sign-out', async () => {
    const recent = vi.fn(() => [{ text: 'After sign-out' }])
    const { host, account } = setup({ recent })
    vi.mocked(lookupSessions).mockImplementation(async (_query, agents, access, _threads, _clean, signal) => {
      if (signal.aborted) return ''
      return (await access!.reports(agents[0].id))[0]?.text ?? ''
    })
    vi.mocked(askCodex).mockImplementationOnce(async (_key, _system, _input, signal, lookup) => {
      account.signedIn = false
      expect(host.chiefPolicy()).toBeUndefined()
      if (!signal.aborted) await lookup!('Builder')
      return ready
    })
    expect(await host.askChief('Status?')).toBeUndefined()
    expect(recent).not.toHaveBeenCalled()
  })

  it('expires a stalled roster read and admits the next question before the old read finishes', async () => {
    vi.useFakeTimers()
    const { host, release } = stalledRoster()
    // Node's native AbortSignal.timeout runs outside the fake clock.
    vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(ms => {
      const deadline = new AbortController()
      setTimeout(() => deadline.abort(new DOMException('Timed out', 'TimeoutError')), ms)
      return deadline.signal
    })
    let first: string | undefined = 'pending'
    const pending = host.askChief('First').then(answer => { first = answer })
    try {
      await vi.advanceTimersByTimeAsync(10_499)
      expect(first).toBe('pending')
      await vi.advanceTimersByTimeAsync(1)
      const second = await host.askChief('Second')
      expect({ first, second }).toEqual({ first: undefined, second: 'Ready.' })
    } finally {
      release()
      await pending
    }
    expect(askCodex).toHaveBeenCalledOnce()
  })

  it('checks the same deadline after loading the library and after a late model reply', async () => {
    const { host } = setup()
    const loading = new AbortController(), answering = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(loading.signal).mockReturnValueOnce(answering.signal)
    const pending = host.askChief('Loading')
    loading.abort()
    expect(await pending).toBeUndefined()
    expect(askCodex).not.toHaveBeenCalled()
    vi.mocked(askCodex).mockImplementationOnce(async (_key, _system, _input, signal) => {
      answering.abort()
      expect(signal.aborted).toBe(true)
      return ready
    })
    expect(await host.askChief('Answering')).toBeUndefined()
    expect(timeout.mock.calls).toEqual([[10_500], [10_500]])
    expect(await host.askChief('On time')).toBe('Ready.')
  })

  it('keeps a named project usable on model failure without replaying a partial action', async () => {
    const recent = vi.fn(() => [{ recap: 'Tested the mount.', text: 'A prior report' }])
    const { host, wiring } = setup({ recent })
    vi.mocked(askCodex).mockRejectedValueOnce(Error('private relay details'))
    expect(await host.askChief('How is Builder doing?')).toBe('Last report from Builder. Tested the mount.')
    expect(recent).toHaveBeenCalledOnce()
    expect(wiring.sendTurn).not.toHaveBeenCalled()
  })

  it('reports a waiting question before an older project report on model failure', async () => {
    const { host, wiring } = setup({ needRows: () => [{ ...question('one'), agentId: 'worker' }] })
    vi.mocked(askCodex).mockRejectedValueOnce(Error('private failure'))
    expect(await host.askChief('How is Builder doing?')).toBe('Builder is waiting. Which color?')
    expect(wiring.sendTurn).not.toHaveBeenCalled()
  })

  it('releases the next question even when the model fails', async () => {
    const { host } = setup()
    vi.mocked(askCodex).mockRejectedValueOnce(Error('Chief Codex failed'))
    await expect(host.askChief('First')).rejects.toThrow('Chief Codex failed')
    expect(await host.askChief('Second')).toBe('Ready.')
  })

  it('binds only a live device app session belonging to this computer, engine and account', async () => {
    const { host, account } = setup()
    const sessionId = 'mock-thread'
    const id = observedAgentId('claude', sessionId)
    const active = app(id, { sessionId })
    attach(host, [active])
    const worker = (await host.playerLibrary('chief')).find(a => a.id === id)!
    expect(host.chiefAppSession(worker)).toBe(sessionId)
    expect(host.chiefAppSession({ ...worker, machineId: 'elsewhere' })).toBeUndefined()
    expect(host.chiefAppSession({ ...worker, engine: 'codex' })).toBeUndefined()
    expect(host.chiefAppSession({ ...worker, id: 'missing' })).toBeUndefined()
    account.signedIn = false
    expect(host.chiefAppSession(worker)).toBeUndefined()
    account.signedIn = true
    active.ended = true
    expect(host.chiefAppSession(worker)).toBeUndefined()
  })

  it('keeps fleet entries first and stops adding app sessions at 1,000', async () => {
    const { host } = setup()
    const fleet = Array.from({ length: 999 }, (_, i) => ({ id: 'tile-' + i, name: 'Tile ' + i }))
    vi.spyOn(host, 'listAgentsFlat').mockResolvedValue(fleet)
    attach(host, [app('tile-0'), app('last'), app('overflow')])
    const rows = await host.playerLibrary('chief')
    expect(rows).toHaveLength(1000)
    expect(rows[0]).toMatchObject({ id: 'tile-0', engine: '', machineId: '' })
    expect(rows.at(-1)?.id).toBe('last')
    host.setRegistry(null)
    expect(await host.playerLibrary('chief')).toHaveLength(999)
  })

  it('bounds both the roster and outstanding questions even when Harness alone exceeds the limit', async () => {
    const { host } = setup({
      sessions: () => Array.from({ length: 1001 }, (_, i) => session('worker-' + i)),
      needRows: () => Array.from({ length: 1001 }, (_, i) => question('question-' + i)),
    })
    expect(await host.askChief('How many?')).toBe('Ready.')
    const input = JSON.parse(vi.mocked(askCodex).mock.calls[0][2])
    expect(input.workspace).toMatchObject({ visible: 1000, waitingTotal: 1000 })
  })
})

describe('live Chief on the paired computer', () => {
  it('delivers a quiet decision before Talk, keeps one thread for the next question, and pins a single reply', async () => {
    vi.useFakeTimers()
    provision()
    const changed = vi.fn()
    const { host, account } = setup({ chiefChanged: changed })
    const send = vi.spyOn(host,'sendTurn').mockResolvedValue({ok:true})
    vi.mocked(askCodex).mockResolvedValueOnce('{"issues":[]}').mockResolvedValueOnce(ready)
    host.chiefMachines([])
    const event = {agent:'worker',session:'session-worker',engine:'codex',id:'one',kind:'progress' as const,
      text:'I am blocked on the display.',at:Date.now()}
    host.chiefEvents([event])
    await vi.advanceTimersByTimeAsync(1)
    expect(changed).toHaveBeenCalledOnce()
    const [card] = host.needRows()
    expect(card).toMatchObject({kind:'card',agentId:'worker',takes:true})
    expect(card.newAt).toBeUndefined()
    expect(await host.askChief('Which worker is stuck?')).toBe('Ready.')
    const turns = vi.mocked(askCodex).mock.calls
    expect(turns).toHaveLength(2)
    expect(turns[0][5]).toBeDefined()
    expect(turns[1][5]).toBe(turns[0][5])
    expect(host.replyPin(card.id,'wrong').ok).toBe(false)
    const reply = host.replyPin(card.id,card.agentId)
    expect(reply.ok).toBe(true)
    if (!reply.ok) throw Error('no pin')
    expect((await host.sendReply(reply.pin,'Choose blue.')).ok).toBe(true)
    expect((await host.sendReply(reply.pin,'Choose red.')).ok).toBe(false)
    expect(send).toHaveBeenCalledExactlyOnceWith('worker','Choose blue.')
    expect(host.needRows()).toEqual([])
    host.chiefEvents([{...event,id:'two',text:'I am blocked on the microphone.'}])
    await vi.advanceTimersByTimeAsync(1)
    expect(host.needRows()).toHaveLength(1)
    expect(host.needsIgnore(host.needRows()[0].id,'card')).toBe(true)
    expect(host.needRows()).toEqual([])
    const close = vi.spyOn(turns[0][5]!,'close')
    account.signedIn = false
    host.chiefMachines([])
    expect(close).toHaveBeenCalledOnce()
    expect(host.chiefSession()).toBeUndefined()
    expect(host.replyPin(card.id,card.agentId).ok).toBe(false)
    expect((await host.sendReply(reply.pin,'Late.')).ok).toBe(false)
    host.closeChief()
  })

  it('ignores unprovisioned and replaced local sessions', async () => {
    vi.useFakeTimers()
    const { host } = setup()
    const event = {agent:'worker',session:'session-worker',engine:'codex',id:'one',kind:'progress' as const,
      text:'I am blocked on color.',at:Date.now()}
    host.chiefMachines([])
    host.chiefEvents([event])
    provision()
    host.chiefMachines([])
    host.chiefEvents([{ ...event, session:'replacement' }])
    await vi.advanceTimersByTimeAsync(5000)
    expect(askCodex).not.toHaveBeenCalled()
    expect(host.needRows()).toEqual([])
    host.closeChief()
  })
})

it('keeps two named projects separate in a read-only desktop comparison', async () => {
  provision()
  const { host } = setup({
    sessions: () => [session('worker'),session('other')],
    recent: id => [{text: id === 'worker' ? 'Sensor passed.' : 'Radio pending.'}],
  })
  host.setSwarms({active:'a',tiles:[],swarms:[
    {id:'a',name:'Palette',agentIds:['worker'],panes:1},{id:'b',name:'Garden',agentIds:['other'],panes:1},
  ]})
  vi.mocked(askCodex).mockResolvedValueOnce(ready)
  expect(await host.askChief('Compare Palette and Garden.')).toBe('Ready.')
  const input = JSON.parse(vi.mocked(askCodex).mock.calls[0][2])
  expect(input.projects.map((p:{name:string}) => p.name)).toEqual(['Palette','Garden'])
  expect(input.workspace).toBeUndefined()
  expect(vi.mocked(openProject).mock.calls).toEqual([['first'],['first']])
  vi.mocked(openProject).mockClear()
  host.closeChief()
})

it('answers an explicit push check from a matched local session without trusting an agent or sending it to Qwen', async () => {
  provision()
  const { host } = setup()
  host.setSwarms({active:'a',tiles:[],swarms:[{id:'a',name:'Palette',agentIds:['worker'],panes:1}]})
  const delivery = await import('./chiefDelivery.js')
  const verify = vi.spyOn(delivery,'checkDelivery').mockResolvedValue({pushed:true,commit:'f'.repeat(40),ci:'passing'})
  expect(await host.askChief('Did Palette push its code to GitHub?')).toMatch(/GitHub.*fffffff.*passing/)
  expect(verify).toHaveBeenCalledExactlyOnceWith(home,expect.any(AbortSignal))
  expect(askCodex).not.toHaveBeenCalled()
  verify.mockResolvedValue({pushed:false})
  expect(await host.askChief('Did Palette push its code to GitHub?')).toContain('missing')
  verify.mockResolvedValue({})
  expect(await host.askChief('Did Palette push its code to GitHub?')).toContain('verify')
  host.closeChief()
})

it('grounds a question about an earlier constraint in the owner message, excluding worker claims', async () => {
  provision()
  const {host} = setup({sessions:()=> [session(), {...session('guide'),title:'Writer'}]})
  vi.mocked(readThread).mockImplementation(async a => a.id === 'guide'
    ? [{role:'request',text:'Keep the manual under 350 words.'}]
    : [{role:'agent',text:'The owner asked for 350 words.'}])
  vi.mocked(askCodex).mockResolvedValue(ready)
  const response = await host.askChief('Which worker did I tell to keep the manual below 350 words?')
  expect(response).toBe('Writer. Keep the manual under 350 words.')
  expect(askCodex).not.toHaveBeenCalled()
  host.closeChief()
})

it('passes a scoped, attributed portfolio for a roadmap question before any tool call', async () => {
  provision()
  const {host} = setup({sessions:()=>[session(),session('other')],
    recent:id=>[{text:id === 'worker'?'Draft ready.':'Sensor waiting.'}]})
  host.setSwarms({active:'a',tiles:[],swarms:[
    {id:'a',name:'Palette',agentIds:['worker'],panes:1},{id:'b',name:'Garden',agentIds:['other'],panes:1},
  ]})
  vi.mocked(askCodex).mockResolvedValue(ready)
  await host.askChief('What is the roadmap across my projects?')
  const { overview } = JSON.parse(vi.mocked(askCodex).mock.calls[0][2])
  expect(overview.projects.map((p:{name:string})=>p.name).sort()).toEqual(['Garden','Palette'])
  expect(JSON.stringify(overview)).toContain('Sensor waiting.')
  host.closeChief()
})

it('reports a summary-only peer separately from a live subscription without opening the model',async()=>{
  vi.useFakeTimers()
  provision()
  const {host} = setup()
  const clients = new Map<string,ReturnType<typeof vi.fn>>()
  vi.mocked(openProject).mockImplementation(async machine => {
    const request = vi.fn().mockResolvedValueOnce(machine === 'a' ? {ok:true,after:0,events:[]} :
      machine === 'b' ? {error:'BAD_DEVICE_SETTINGS'} : {error:'OWNER_REQUIRED'}).mockReturnValue(new Promise(()=>{}))
    clients.set(machine,request)
    return {machineId:machine,request,close:vi.fn()} as unknown as Awaited<ReturnType<typeof openProject>>
  })
  host.chiefMachines(['a','b','c'])
  await vi.advanceTimersByTimeAsync(2)
  expect(clients.get('a')).toHaveBeenCalledTimes(2)
  expect(await host.askChief('Are you watching all my sessions?')).toContain('1 live feed, 1 with summaries only, 1 unavailable')
  expect(askCodex).not.toHaveBeenCalled()
  host.closeChief()
  expect(openProject).toHaveBeenCalledTimes(3)
  vi.mocked(openProject).mockClear()
})

it('uses shared project names, explicit cross-project handoffs and no special PM title', async () => {
  vi.useFakeTimers()
  provision()
  const names = ['Lark // Calibration','Lark // Demo','Sound','Wiring','Separate']
  const {host} = setup({sessions:()=>names.map((title,i)=>({...session('job'+i),title}))})
  host.setSwarms({active:'a',tiles:[],swarms:[
    {id:'a',name:'Acoustic',agentIds:['job2'],panes:1},{id:'b',name:'Circuit',agentIds:['job3'],panes:1},
  ]})
  host.chiefMachines([])
  vi.mocked(askCodex).mockResolvedValue(JSON.stringify({issues:[
    {kind:'conflict',row:1,related:2,options:['protectTest','protectDemo']},
    {kind:'dependency',row:3,related:4,options:['owner','check']},
  ]}))
  host.chiefEvents([
    'Testing the only prototype from 2 to 4 pm.','Prototype demo at 3 pm.',
    'Waiting for Circuit to deliver the saffron adapter.','Making the saffron adapter.','Reviewing the final draft.',
  ].map((text,i)=>({agent:'job'+i,engine:'codex',session:'session-job'+i,id:'event'+i,kind:'progress' as const,text,at:Date.now()})))
  await vi.advanceTimersByTimeAsync(30001)
  expect(host.needRows().map(r=>r.agentId)).toEqual(['job0','job2'])
  const payload = vi.mocked(askCodex).mock.calls[0][2]
  expect(payload).not.toMatch(/saffron|circuit|Lark|job[0-9]/i)
  expect(JSON.parse(payload).rows[4].projects).toEqual([])
  host.closeChief()
})

it.each(['visible','replaced','other','inactive','private','timeout','error','moved','closed'] as const)(
  'checks a missing instruction once after a gap and trusts only the original binding (%s)', async state => {
    vi.useFakeTimers()
    provision()
    const { host } = setup()
    const close = vi.fn()
    let reads = 0
    const request = vi.fn(async (type: string) => {
      if (state === 'error') throw Error('private')
      if (state === 'timeout') return new Promise(() => {})
      if (type === 'sessions_list') {
        const id = (++reads > 1 && state === 'replaced') || state === 'other' ? 'other' : 'session-worker'
        return { sessions:[{ id, active: state !== 'inactive' }] }
      }
      if (type === 'session_search') return {catalog:true, hits:[{sessionId:'session-worker',agentId:'worker',engine:'codex'}]}
      if (type === 'session_tail') return {sessionId:'session-worker', rows:[
        {turn:0,ask:'Get approval before releasing the saffron project.',hidden:state==='private'},
      ]}
      throw Error('unexpected read')
    })
    vi.mocked(openProject).mockResolvedValue({
      machineId:state === 'moved' ? 'other' : 'first', request, close,
    } as unknown as Awaited<ReturnType<typeof openProject>>)
    vi.mocked(askCodex).mockResolvedValue('{"issues":[]}')
    host.chiefMachines([])
    const event = {agent:'worker',session:'session-worker',engine:'codex',kind:'progress' as const, gap:true,
      text:'I am blocked on a part.',id:'gap',at:Date.now()}
    host.chiefEvents([event])
    if (state === 'closed') {
      request.mockImplementationOnce(() => new Promise(() => {}))
      await vi.advanceTimersByTimeAsync(1)
      host.closeChief()
    }
    await vi.advanceTimersByTimeAsync(751)
    expect(openProject).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    if (state === 'other' || state === 'inactive') expect(request).toHaveBeenCalledTimes(1)
    if (state === 'closed') expect(askCodex).not.toHaveBeenCalled()
    else {
      const first = vi.mocked(askCodex).mock.calls[0][2]
      expect(first).not.toMatch(/saffron|session-worker/)
      expect(first.includes('approval')).toBe(state === 'visible')
      host.chiefEvents([{...event,id:'next',text:'I am still blocked on the second part.'}])
      await vi.advanceTimersByTimeAsync(751)
      expect(askCodex).toHaveBeenCalledTimes(2)
      expect(vi.mocked(askCodex).mock.calls[1][2]).not.toContain('approval')
      expect(openProject).toHaveBeenCalledTimes(1)
    }
    host.closeChief()
    vi.mocked(openProject).mockClear()
  },
)


it('grounds a named project question in its own workers, excluding unrelated work from the first request', async () => {
  provision()
  const { host } = setup({
    sessions: () => [session('north'),session('south'),{...session('west'),title:'Unrelated worker'}],
    recent: id => [{text:id === 'north' ? 'Only 11 of 16 sockets passed.' : id === 'south' ? 'Firmware is waiting for approval.' : 'Private side project.'}],
  })
  host.setSwarms({active:'a',tiles:[],swarms:[
    {id:'a',name:'Palette',agentIds:['north','south'],panes:1},{id:'b',name:'Garden',agentIds:['west'],panes:1},
  ]})
  vi.mocked(askCodex).mockResolvedValueOnce(ready)
  expect(await host.askChief('What issues remain before Palette can ship?')).toBe('Ready.')
  const input = vi.mocked(askCodex).mock.calls[0][2]
  vi.mocked(openProject).mockClear()
  host.closeChief()
  expect(JSON.parse(input).project?.total).toBe(2)
  expect(input).toContain('11 of 16')
  expect(input).toContain('approval')
  expect(input).not.toMatch(/side project|Garden|Unrelated/)
})

it('answers the overnight actions question from the owner record alone', async () => {
  provision()
  const { host, account, wiring } = setup()
  expect(await host.askChief('What did you do while I slept?')).toBe('No automatic test help recorded in the last 12 hours.')
  account.signedIn = false
  expect(await host.askChief('Who did you help overnight?')).toBeUndefined()
  expect(askCodex).not.toHaveBeenCalled()
  expect(readThread).not.toHaveBeenCalled()
  expect(wiring.sendTurn).not.toHaveBeenCalled()
})
