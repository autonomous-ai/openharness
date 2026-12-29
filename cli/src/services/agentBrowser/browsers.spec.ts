import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Browsers, type BrowserState } from './browsers.js'
import type { Containers } from './containers.js'
import { PodmanError, type Availability, type Podman } from './podman.js'
import { defaultSettings, type BrowserSettings } from './settings.js'
import type { Setup } from './setup.js'
import { StateFile } from './stateFile.js'

const GiB = 1024 ** 3
const IMAGE = 'harness-browser:abc-2026w46'
const host = { timeZone: 'Asia/Ho_Chi_Minh', languages: 'vi-VN' }
const proxy = { scheme: 'http' as const, host: 'proxy.example', port: 8080, username: 'u', password: 'proxy-s3cret' }

const label = (s: BrowserState | undefined) => (s ? [s.state, s.step ?? s.error].filter(Boolean).join('/') : 'none')
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

let dir: string
let path: string
beforeEach(() => {
  vi.useFakeTimers()
  dir = mkdtempSync(join(tmpdir(), 'agent-browsers-'))
  path = join(dir, 'agent-browser.json')
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

/**
 * Everything Browsers drives, as fakes: a container "runs" from its start until it is stopped, removed or crashed.
 * `running` holds agents, as Podman's labels say; Containers is handed a profile for the name, the agent's id unless
 * its browser moved. Podman is made for [platform], and names no machine until a spec says it does.
 */
function rig(platform: NodeJS.Platform = 'darwin') {
  const running = new Set<string>()
  const named = new Map<string, string>()
  const agentNamed = (profile: string) => named.get(profile) ?? profile
  const exitCodes = new Map<string, number>()
  const availability: { value: Availability } = { value: { state: 'ready' } }
  const connection: { value: string | null } = { value: null }
  const podman = {
    platform,
    available: vi.fn(async (_fresh?: 'always' | 'unlessReady') => availability.value),
    machineName: vi.fn((): string | null => null),
    connection: () => connection.value,
    useConnection: vi.fn((name: string) => { connection.value = name }),
    startMachine: vi.fn(async () => {}),
    memoryBytes: vi.fn(async () => 17 * GiB),
  }
  const gone = (profile: string) => {
    running.delete(agentNamed(profile))
    named.delete(profile)
  }
  const containers = {
    start: vi.fn(async (agentId: string, profile: string, _image: string, _settings: BrowserSettings, _zone: string, _secretId: string) => {
      running.add(agentId)
      named.set(profile, agentId)
      return { limitsDropped: [] as string[] }
    }),
    stop: vi.fn(async (profile: string) => gone(profile)),
    remove: vi.fn(async (profile: string) => gone(profile)),
    sweep: vi.fn(async (_listed: (agentId: string) => boolean) => 0),
    running: vi.fn(async () => [...running]),
    ready: vi.fn(async (profile: string) => running.has(agentNamed(profile))),
    exitCode: vi.fn(async (agentId: string) => (running.has(agentId) ? null : exitCodes.get(agentId) ?? null)),
  }
  const setup = { run: vi.fn(async (_from: unknown): Promise<void> => {}) }
  const image = vi.fn(async () => IMAGE)
  const exitZone = vi.fn(async (_proxy: unknown): Promise<string | null> => null)
  const seen = new Map<string, string[]>()
  const measured: string[] = []
  const logged: string[] = []
  const closed: string[] = []
  const podmanAnswered = vi.fn()
  const state = new StateFile(path)
  const browsers: Browsers = new Browsers({
    podman: podman as unknown as Podman,
    containers: containers as unknown as Containers,
    setup: setup as unknown as Setup,
    image,
    state,
    host,
    exitZone,
    changed: agentId => seen.set(agentId, [...(seen.get(agentId) ?? []), label(browsers.state(agentId))]),
    closeViewers: agentId => closed.push(agentId),
    measure: name => measured.push(name),
    log: line => logged.push(line),
    podmanAnswered,
  })
  /** The container exits, and nothing has told Browsers yet. */
  const vanish = (agentId: string, code: number) => {
    running.delete(agentId)
    exitCodes.set(agentId, code)
  }
  const crash = (agentId: string, code: number) => {
    vanish(agentId, code)
    browsers.exited(agentId)
  }
  return { browsers, podman, containers, setup, image, exitZone, state, availability, connection, running, seen, measured, logged, closed, podmanAnswered, vanish, crash }
}

const shown = (r: ReturnType<typeof rig>, agentId: string) => label(r.browsers.state(agentId))
/** A start whose container comes up at once has settled after this. */
const settle = async () => { for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0) }

describe('Browsers', () => {
  it('start with no podman and no setup running is failed needs_setup', async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    expect(shown(r, 'a1')).toBe('failed/needs_setup')
    expect(r.containers.start).not.toHaveBeenCalled()
    expect(r.measured).toEqual(['agent_browser_start_failed', 'agent_browser_failed_needs_setup'])
  })

  it('setUp reports steps and then starts the waiting browsers', async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    let recorded: unknown
    r.setup.run.mockImplementation(async () => {
      r.browsers.setupStep('installing')
      recorded = r.state.read().setup
      r.browsers.setupStep('starting_podman')
      r.browsers.setupStep(null)
    })
    await r.browsers.setUp()
    expect(r.setup.run).toHaveBeenCalledWith({ step: null })
    expect(recorded).toEqual({ step: 'installing' })
    expect(r.state.read().setup).toBeNull()
    expect(r.seen.get('a1')).toEqual(['starting', 'failed/needs_setup', 'setup/installing', 'setup/starting_podman', 'setup/building', 'starting', 'ready'])
    expect(r.measured).toContain('agent_browser_setup_ok')
    // Setup just put Podman here: its availability, cached from before the install, is not asked again.
    expect(r.podman.available).toHaveBeenCalledTimes(1)
  })

  it('the connection name survives a restart through the state file', async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'wont_start', ownMachine: true }
    await r.browsers.start('a1')
    r.setup.run.mockImplementationOnce(async () => {
      r.connection.value = 'harness'
      r.browsers.setupStep(null)
    })
    await r.browsers.setUp()
    expect(shown(r, 'a1')).toBe('ready')
    expect(r.state.read().connection).toBe('harness')
    // The daemon starts again: its new Podman runs on Harness's machine before anything asks it.
    const again = rig()
    expect(again.podman.useConnection).toHaveBeenCalledWith('harness')
    expect(again.podman.available).not.toHaveBeenCalled()
    // A file that cannot be read names itself at resume; until then Podman keeps the default.
    writeFileSync(path, '{ broken')
    expect(rig().podman.useConnection).not.toHaveBeenCalled()
  })

  it('a start while setup runs waits for it', async () => {
    const r = rig()
    const run = deferred<void>()
    r.setup.run.mockImplementation(async () => { r.browsers.setupStep('installing'); return await run.promise })
    const setUp = r.browsers.setUp()
    expect(r.browsers.setUp()).toBe(setUp)
    await r.browsers.start('a1')
    expect(shown(r, 'a1')).toBe('setup/installing')
    expect(r.podman.available).not.toHaveBeenCalled()
    run.resolve()
    await setUp
    expect(shown(r, 'a1')).toBe('ready')
    expect(r.setup.run).toHaveBeenCalledTimes(1)
  })

  it('a start in the moment before setup reports its first step joins it', async () => {
    const r = rig()
    const run = deferred<void>()
    r.setup.run.mockReturnValueOnce(run.promise)
    const setUp = r.browsers.setUp()
    await r.browsers.start('a1')
    expect(shown(r, 'a1')).toBe('starting')
    r.browsers.setupStep('starting_podman')
    expect(shown(r, 'a1')).toBe('setup/starting_podman')
    run.resolve()
    await setUp
    expect(shown(r, 'a1')).toBe('ready')
  })

  /** a1 waited for setup, which put Podman here and now starts it: a1 waits for the first image build. */
  async function buildingAfterSetup(r: ReturnType<typeof rig>) {
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    const build = deferred<string>()
    r.image.mockReturnValueOnce(build.promise)
    r.setup.run.mockImplementationOnce(async () => { r.availability.value = { state: 'ready' } })
    const setUp = r.browsers.setUp()
    await settle()
    expect(shown(r, 'a1')).toBe('setup/building')
    return { build, setUp }
  }

  // It waited for a setup that had already taken the browsers it starts, and showed starting until a Retry or another
  // Start (#5080).
  it('a start while setup starts the browsers that waited for it starts on its own', async () => {
    const r = rig()
    const { build, setUp } = await buildingAfterSetup(r)
    await r.browsers.start('a2')
    expect(shown(r, 'a2')).toBe('ready')
    build.resolve(IMAGE)
    await setUp
    expect(shown(r, 'a1')).toBe('ready')
    expect(r.containers.start.mock.calls.map(call => call[0])).toEqual(['a2', 'a1'])
    expect(r.setup.run).toHaveBeenCalledOnce()
  })

  it('a start that needs setup once setup took the browsers that waited is told so, and Install runs setup again', async () => {
    const r = rig()
    const { build, setUp } = await buildingAfterSetup(r)
    // a2's machine is stopped, and will not start.
    r.availability.value = { state: 'stopped' }
    r.podman.startMachine.mockRejectedValueOnce(new PodmanError('needs_setup', 'the VM did not boot', undefined, 'wont_start'))
    await r.browsers.start('a2')
    expect(r.browsers.state('a2')).toEqual({ state: 'failed', error: 'needs_setup', cause: 'wont_start', platform: 'darwin' })
    // The person's Install, while a1 still waits for its image, makes Harness's own machine and starts a2.
    r.setup.run.mockImplementationOnce(async () => { r.availability.value = { state: 'ready' } })
    const again = r.browsers.setUp()
    expect(again).not.toBe(setUp)
    await again
    expect(shown(r, 'a2')).toBe('ready')
    expect(shown(r, 'a1')).toBe('setup/building')
    build.resolve(IMAGE)
    await setUp
    expect(shown(r, 'a1')).toBe('ready')
    expect(r.setup.run).toHaveBeenCalledTimes(2)
  })

  it('a start whose turn comes as setup fails measures Podman itself', async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    const run = deferred<void>()
    r.setup.run.mockReturnValueOnce(run.promise)
    const setUp = r.browsers.setUp()
    await settle()
    // Asked for first, a2's start has its turn just after setup's failure is shown on a1, the browser that waited.
    const started = r.browsers.start('a2')
    run.reject(new PodmanError('podman_manual', 'No desktop session here to ask for the password'))
    await Promise.all([setUp, started])
    expect(shown(r, 'a1')).toBe('failed/podman_manual')
    expect(shown(r, 'a2')).toBe('failed/needs_setup')
  })

  it('a start that fails after its stop shows nothing', async () => {
    const r = rig()
    const slow = deferred<{ limitsDropped: string[] }>()
    r.containers.start.mockReturnValueOnce(slow.promise)
    const started = r.browsers.start('a1')
    await settle()
    await Promise.all([r.browsers.stop('a1'), (slow.reject(new PodmanError('podman_failed', 'podman create failed')), started)])
    expect(shown(r, 'a1')).toBe('none')
    expect(r.measured).toEqual([])
  })

  it('setup that fails names it on every waiting browser, and Retry runs setup again', async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    await r.browsers.start('a2')
    r.setup.run.mockRejectedValueOnce(new PodmanError('podman_install_failed', 'osascript exited 1: User canceled'))
    await r.browsers.setUp()
    expect(shown(r, 'a1')).toBe('failed/podman_install_failed')
    expect(shown(r, 'a2')).toBe('failed/podman_install_failed')
    expect(r.measured).toContain('agent_browser_setup_failed')
    expect(r.logged).toContain('agent browser: setup failed · PodmanError PODMAN_INSTALL_FAILED')
    r.setup.run.mockRejectedValueOnce(new PodmanError('podman_manual', 'pkexec is not installed'))
    await r.browsers.retry('a1')
    expect(shown(r, 'a1')).toBe('failed/podman_manual')
    await r.browsers.retry('a1')
    expect(r.setup.run).toHaveBeenCalledTimes(3)
    expect(shown(r, 'a1')).toBe('ready')
    expect(shown(r, 'a2')).toBe('ready')
  })

  it('setup that fails with no Podman state of its own is Podman not running, logged by its kind', async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    r.setup.run.mockRejectedValueOnce(new Error('spawn EACCES'))
    await r.browsers.setUp()
    expect(shown(r, 'a1')).toBe('failed/podman_down')
    expect(r.logged).toContain('agent browser: setup failed · Error')
  })

  it('start starts a stopped machine first', async () => {
    const r = rig()
    r.availability.value = { state: 'stopped' }
    await r.browsers.start('a1')
    expect(r.podman.startMachine).toHaveBeenCalledOnce()
    expect(r.podman.startMachine.mock.invocationCallOrder[0]).toBeLessThan(r.containers.start.mock.invocationCallOrder[0]!)
    expect(shown(r, 'a1')).toBe('ready')
  })

  it('a first start with no image shows setup/building until the build ends, then starting, then ready', async () => {
    const r = rig()
    const build = deferred<string>()
    r.image.mockReturnValueOnce(build.promise)
    const started = r.browsers.start('a1')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(shown(r, 'a1')).toBe('setup/building')
    build.resolve(IMAGE)
    await started
    expect(r.seen.get('a1')).toEqual(['starting', 'setup/building', 'starting', 'ready'])
  })

  it('resume with the step starting_podman runs setUp', async () => {
    const setup = { step: 'starting_podman' }
    writeFileSync(path, JSON.stringify({ browsers: {}, deleting: [], setup }), { mode: 0o600 })
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_machine' }
    const run = deferred<void>()
    r.setup.run.mockReturnValueOnce(run.promise)
    await r.browsers.resume()
    expect(r.setup.run).toHaveBeenCalledWith(setup)
    await r.browsers.start('a1')
    expect(shown(r, 'a1')).toBe('setup/starting_podman')
    run.resolve()
    await settle()
  })

  it('resume with the step installing does not run the installer', async () => {
    writeFileSync(path, JSON.stringify({ browsers: {}, deleting: [], setup: { step: 'installing' } }), { mode: 0o600 })
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.resume()
    expect(r.setup.run).not.toHaveBeenCalled()
    // A start shows what Podman needs now, as it measured it: its fix, not the install that was cut off (#5080).
    await r.browsers.start('a1')
    expect(r.browsers.state('a1')).toEqual({ state: 'failed', error: 'needs_setup', cause: 'no_podman', platform: 'darwin' })
    await r.browsers.retry('a1')
    expect(r.setup.run).not.toHaveBeenCalled()
    // Only the person's Install raises the password dialog, from the recorded step.
    await r.browsers.setUp()
    expect(r.setup.run).toHaveBeenCalledWith({ step: 'installing' })
  })

  it('start goes starting then ready, looking for the marker once a second for at most 60 s', async () => {
    const r = rig()
    r.containers.ready.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    const started = r.browsers.start('a1')
    await vi.advanceTimersByTimeAsync(2_000)
    await started
    expect(r.seen.get('a1')).toEqual(['starting', 'ready'])
    expect(r.containers.ready).toHaveBeenCalledTimes(3)
    expect(r.measured).toEqual(['agent_browser_start_ok'])

    r.containers.ready.mockReset().mockResolvedValue(false)
    const never = r.browsers.start('a2')
    await vi.advanceTimersByTimeAsync(120_000)
    await never
    expect(r.containers.ready).toHaveBeenCalledTimes(60)
    expect(shown(r, 'a2')).toBe('failed/browser_stopped')
  })

  it('failures are named', async () => {
    // The state the panel shows, and the kind the log line names in its place.
    const cases: Array<[string, string, (r: ReturnType<typeof rig>) => void]> = [
      ['podman_old', 'PodmanError PODMAN_OLD', r => { r.availability.value = { state: 'podman_old' } }],
      ['podman_memory', 'PodmanError PODMAN_MEMORY', r => { r.availability.value = { state: 'podman_memory' } }],
      ['podman_down', 'PodmanError PODMAN_DOWN', r => { r.podman.available.mockRejectedValue(new PodmanError('podman_down', 'Podman is not running')) }],
      ['podman_down', 'PodmanError PODMAN_DOWN', r => { r.availability.value = { state: 'stopped' }; r.podman.startMachine.mockRejectedValue(new PodmanError('podman_down', 'machine did not start')) }],
      // A podman call that failed or timed out is Podman not running, the failure the panel has copy for.
      ['podman_down', 'PodmanError PODMAN_FAILED', r => { r.containers.start.mockRejectedValue(new PodmanError('podman_failed', 'podman create timed out after 30000 ms')) }],
      ['podman_down', 'Error', r => { r.containers.start.mockRejectedValue(new Error('spawn EACCES')) }],
      ['image_failed', 'PodmanError IMAGE_FAILED', r => { r.image.mockRejectedValue(new PodmanError('image_failed', 'E: Unable to locate package')) }],
      ['browser_limit', 'PodmanError BROWSER_LIMIT', r => { r.podman.memoryBytes.mockResolvedValue(3 * GiB); r.running.add('other') }],
    ]
    for (const [state, kind, arrange] of cases) {
      const r = rig()
      arrange(r)
      await r.browsers.start('a1')
      expect(shown(r, 'a1')).toBe(`failed/${state}`)
      expect(r.measured).toEqual(['agent_browser_start_failed', `agent_browser_failed_${state}`])
      expect(r.logged).toEqual([`agent browser a1: failed · ${kind}`])
    }
  })

  it('exit codes 3, 4 and 5 go straight to failed and are not restarted', async () => {
    for (const [code, state] of [[3, 'profile_unwritable'], [4, 'proxy_failed'], [5, 'device_failed']] as const) {
      const r = rig()
      await r.browsers.start('a1')
      r.crash('a1', code)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(shown(r, 'a1')).toBe(`failed/${state}`)
      expect(r.containers.start).toHaveBeenCalledOnce()
      expect(r.measured).toContain(`agent_browser_failed_${state}`)
    }
  })

  it('an exit while the browser starts is seen without waiting out the 60 s', async () => {
    const r = rig()
    r.containers.ready.mockResolvedValue(false)
    const started = r.browsers.start('a1')
    await settle()
    r.crash('a1', 4)
    await vi.advanceTimersByTimeAsync(1_000)
    await started
    expect(shown(r, 'a1')).toBe('failed/proxy_failed')
    expect(r.containers.ready).toHaveBeenCalledTimes(1)
  })

  it('retry on browser_limit starts the browser once another has stopped; the limit counts running browsers only', async () => {
    const r = rig()
    r.podman.memoryBytes.mockResolvedValue(3 * GiB)
    await r.browsers.start('a1')
    await r.browsers.start('a2')
    expect(shown(r, 'a2')).toBe('failed/browser_limit')
    // Its own running browser never counts against it.
    await r.browsers.start('a1')
    expect(shown(r, 'a1')).toBe('ready')
    await r.browsers.stop('a1')
    await r.browsers.retry('a2')
    expect(shown(r, 'a2')).toBe('ready')
  })

  it('starts at the same moment over the limit start exactly the limit, and a failed start gives its slot back', async () => {
    const r = rig()
    // A 4 GB Podman machine: one browser.
    r.podman.memoryBytes.mockResolvedValue(4 * GiB)
    const agents = ['a1', 'a2', 'a3']
    await Promise.all(agents.map(agentId => r.browsers.start(agentId)))
    expect(agents.map(agentId => shown(r, agentId)).sort()).toEqual(['failed/browser_limit', 'failed/browser_limit', 'ready'])
    expect(r.containers.start).toHaveBeenCalledOnce()
    for (const agentId of agents) await r.browsers.stop(agentId)
    r.containers.start.mockRejectedValueOnce(new PodmanError('podman_failed', 'podman create failed: image not known'))
    await r.browsers.start('a4')
    expect(shown(r, 'a4')).toBe('failed/podman_down')
    await r.browsers.start('a5')
    expect(shown(r, 'a5')).toBe('ready')
  })

  it('a browser not ready within 60 s is removed, so it holds no slot', async () => {
    const r = rig()
    r.podman.memoryBytes.mockResolvedValue(4 * GiB)
    r.containers.ready.mockResolvedValue(false)
    const never = r.browsers.start('a1')
    await vi.advanceTimersByTimeAsync(120_000)
    await never
    expect(shown(r, 'a1')).toBe('failed/browser_stopped')
    expect(r.containers.stop).toHaveBeenCalledWith('a1')
    expect(r.running.has('a1')).toBe(false)
    // A removal that fails is logged, and the browser still shows why it stopped.
    r.containers.stop.mockRejectedValueOnce(new PodmanError('podman_failed', 'podman rm timed out after 30000 ms'))
    const again = r.browsers.start('a2')
    await vi.advanceTimersByTimeAsync(120_000)
    await again
    expect(shown(r, 'a2')).toBe('failed/browser_stopped')
    expect(r.logged.slice(-2)).toEqual([
      'agent browser a2: the browser that was not ready was not removed · PodmanError PODMAN_FAILED',
      'agent browser a2: failed · PodmanError BROWSER_STOPPED',
    ])
  })

  it('a start whose listing Podman answered says so, for the event stream to try again', async () => {
    const r = rig()
    await r.browsers.start('a1')
    expect(r.podmanAnswered).toHaveBeenCalledOnce()
    const down = rig()
    down.containers.running.mockRejectedValue(new PodmanError('podman_failed', 'podman ps failed: machine is not running'))
    await down.browsers.start('a1')
    expect(down.podmanAnswered).not.toHaveBeenCalled()
  })

  it("the proxy's secret id changes with its password alone, outlives a restart and is never handed out", async () => {
    const r = rig()
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    const lastId = (of = r) => of.containers.start.mock.calls.at(-1)![5]
    const withProxy = { ...defaultSettings(host), proxy }
    await r.browsers.saveSettings('a1', withProxy)
    await r.browsers.start('a1')
    const first = lastId()
    expect(first).toMatch(uuid)
    expect(r.containers.start.mock.calls.at(-1)![3]).toEqual(withProxy)
    expect(r.browsers.settings('a1')).toEqual(withProxy)
    // Kept beside the password, in the person's own 0600 file.
    expect(r.state.read().browsers.a1!.proxy).toMatchObject({ password: proxy.password, secretId: first })
    await r.browsers.saveSettings('a1', { ...withProxy, screen: '1366x768' })
    await settle()
    expect(r.containers.start).toHaveBeenCalledTimes(2)
    expect(lastId()).toBe(first)
    const restarted = rig()
    await restarted.browsers.start('a1')
    expect(lastId(restarted)).toBe(first)
    await r.browsers.saveSettings('a1', { ...withProxy, proxy: { ...proxy, password: 'n3w-pass' } })
    await settle()
    expect(r.containers.start).toHaveBeenCalledTimes(3)
    expect(lastId()).toMatch(uuid)
    expect(lastId()).not.toBe(first)
    await r.browsers.saveSettings('a1', defaultSettings(host))
    await settle()
    expect(lastId()).toBe('')
  })

  it('exit restarts at most 3 times in a row with backoff 1 s, 2 s, 4 s; a fourth gives browser_stopped', async () => {
    const r = rig()
    await r.browsers.start('a1')
    for (const wait of [1_000, 2_000, 4_000]) {
      r.crash('a1', 137)
      await settle()
      expect(shown(r, 'a1')).toBe('starting')
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(r.running.has('a1')).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(shown(r, 'a1')).toBe('ready')
    }
    r.crash('a1', 137)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(shown(r, 'a1')).toBe('failed/browser_stopped')
    expect(r.logged.slice(-2)).toEqual(['agent browser a1: the browser exited (137) 4 times in a row', 'agent browser a1: failed (browser_stopped)'])
    expect(r.containers.start).toHaveBeenCalledTimes(4)
    // Retry starts over.
    await r.browsers.retry('a1')
    r.crash('a1', 137)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(shown(r, 'a1')).toBe('ready')
  })

  it('the count resets after 10 minutes ready', async () => {
    const r = rig()
    await r.browsers.start('a1')
    for (let i = 0; i < 6; i++) {
      r.crash('a1', 0)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(shown(r, 'a1')).toBe('ready')
      await vi.advanceTimersByTimeAsync(10 * 60_000)
    }
  })

  it('an exit the service asked for is not counted', async () => {
    const r = rig()
    await r.browsers.start('a1')
    // A settings change and a move to a new image create the container again: the old one's exit comes after.
    await r.browsers.saveSettings('a1', { ...defaultSettings(host), screen: '1366x768' })
    await settle()
    r.browsers.exited('a1')
    r.image.mockResolvedValue('harness-browser:def-2026w47')
    await r.browsers.start('a1')
    r.browsers.exited('a1')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(shown(r, 'a1')).toBe('ready')
    expect(r.containers.start).toHaveBeenCalledTimes(3)
    await r.browsers.stop('a1')
    r.browsers.exited('a1')
    await r.browsers.start('a2')
    await r.browsers.delete('a2')
    r.browsers.exited('a2')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.containers.start).toHaveBeenCalledTimes(4)
    expect(shown(r, 'a1')).toBe('none')
    expect(r.closed).toEqual(['a1', 'a2'])
    // None of them counted: three crashes in a row still restart.
    await r.browsers.start('a1')
    for (let i = 0; i < 3; i++) {
      r.crash('a1', 1)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(shown(r, 'a1')).toBe('ready')
    }
  })

  it('a stop while a restart waits cancels it', async () => {
    const r = rig()
    await r.browsers.start('a1')
    r.crash('a1', 137)
    await settle()
    await r.browsers.stop('a1')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.containers.start).toHaveBeenCalledOnce()
    expect(shown(r, 'a1')).toBe('none')
  })

  // CLI 0.6.40 on a Mac (2026-11-12): a Stop came while Podman was still asked about an exit, and the exit was taken
  // for a crash. It logged "starting it again in 1 s", showed `starting`, and armed a restart the stop had already
  // cleared for, which started the browser again after the stop had removed it.
  it('an exit still being looked at when the browser is stopped is not restarted, logged or shown starting; a crash while it is on still is', async () => {
    const r = rig()
    await r.browsers.start('a1')
    const code = deferred<number | null>()
    r.containers.exitCode.mockImplementationOnce(() => code.promise)
    r.crash('a1', 0)
    await settle()
    expect(r.containers.exitCode).toHaveBeenCalledOnce()
    const stopped = r.browsers.stop('a1')
    code.resolve(0)
    await stopped
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.logged.filter(line => line.includes('starting it again'))).toEqual([])
    expect(r.seen.get('a1')).toEqual(['starting', 'ready', 'none'])
    expect(r.containers.start).toHaveBeenCalledOnce()
    expect(r.running.has('a1')).toBe(false)
    expect(shown(r, 'a1')).toBe('none')
    await r.browsers.start('a1')
    r.crash('a1', 0)
    await settle()
    expect(shown(r, 'a1')).toBe('starting')
    expect(r.logged.at(-1)).toBe('agent browser a1: the browser exited (0); starting it again in 1 s')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(shown(r, 'a1')).toBe('ready')
    expect(r.containers.start).toHaveBeenCalledTimes(3)
  })

  // Review, 2026-11-12: an exit heard again while Podman was asked about it (the event, and the look at what runs after
  // the stream reconnected) armed a second restart. The first one's timer was lost, so a stop did not clear it, and it
  // started the browser after the stop.
  it('one exit heard twice while it is looked at restarts the browser once, and a stop after it leaves it off', async () => {
    const r = rig()
    await r.browsers.start('a1')
    const code = deferred<number | null>()
    r.containers.exitCode.mockImplementationOnce(() => code.promise)
    r.crash('a1', 0)
    await settle()
    r.browsers.exited('a1')
    code.resolve(0)
    await settle()
    expect(r.logged.filter(line => line.includes('starting it again'))).toEqual(['agent browser a1: the browser exited (0); starting it again in 1 s'])
    await r.browsers.stop('a1')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.containers.start).toHaveBeenCalledOnce()
    expect(r.running.has('a1')).toBe(false)
    expect(shown(r, 'a1')).toBe('none')
  })

  it('a stop while the start looks for the ready marker leaves the browser off, never ready', async () => {
    const r = rig()
    const ready = deferred<boolean>()
    r.containers.ready.mockImplementationOnce(() => ready.promise)
    const started = r.browsers.start('a1')
    await settle()
    expect(r.containers.ready).toHaveBeenCalledOnce()
    const stopped = r.browsers.stop('a1')
    ready.resolve(true)
    await Promise.all([started, stopped])
    expect(r.seen.get('a1')).toEqual(['starting', 'none'])
    expect(r.measured).not.toContain('agent_browser_start_ok')
    expect(shown(r, 'a1')).toBe('none')
  })

  it('operations are serialized per agent; different agents run in parallel', async () => {
    const r = rig()
    const slow = deferred<{ limitsDropped: string[] }>()
    r.containers.start.mockImplementationOnce(async (agentId: string) => { await slow.promise; r.running.add(agentId); return { limitsDropped: [] } })
    const first = r.browsers.start('a1')
    await settle()
    const stopped = r.browsers.stop('a1')
    // Asked for and then stopped before its turn came: it never starts.
    const late = r.browsers.start('a1')
    const stoppedAgain = r.browsers.stop('a1')
    await r.browsers.start('a2')
    expect(shown(r, 'a2')).toBe('ready')
    expect(r.containers.stop).not.toHaveBeenCalled()
    slow.resolve({ limitsDropped: [] })
    await Promise.all([first, stopped, late, stoppedAgain])
    expect(r.containers.start.mock.calls.filter(call => call[0] === 'a1')).toHaveLength(1)
    expect(r.containers.stop).toHaveBeenCalledWith('a1')
    expect(r.running.has('a1')).toBe(false)
  })

  it('delete during build leaves no container', async () => {
    const r = rig()
    const build = deferred<string>()
    r.image.mockReturnValueOnce(build.promise)
    const started = r.browsers.start('a1')
    await settle()
    const deleted = r.browsers.delete('a1')
    await vi.advanceTimersByTimeAsync(2_000)
    build.resolve(IMAGE)
    await Promise.all([started, deleted])
    expect(r.containers.start).not.toHaveBeenCalled()
    expect(r.containers.remove).toHaveBeenCalledWith('a1')
    expect(r.state.read().browsers).toEqual({})
    expect(shown(r, 'a1')).toBe('none')
  })

  it('delete is recorded first, closes viewers, and resumes after a crash', async () => {
    const r = rig()
    await r.browsers.start('a1')
    let recorded: unknown
    r.containers.remove.mockImplementationOnce(async () => {
      recorded = r.state.read().deleting
      throw new PodmanError('podman_failed', 'podman rm timed out after 30000 ms')
    })
    await r.browsers.delete('a1')
    expect(recorded).toEqual(['a1'])
    expect(r.closed).toEqual(['a1'])
    expect(r.state.read().deleting).toEqual(['a1'])
    expect(r.logged).toContain('agent browser a1: its queued work failed · PodmanError PODMAN_FAILED')
    r.containers.remove.mockRejectedValueOnce(new PodmanError('podman_failed', 'podman rm timed out after 30000 ms'))
    await r.browsers.delete('a1')
    expect(r.state.read().deleting).toEqual(['a1'])

    const after = rig()
    await after.browsers.resume()
    expect(after.containers.remove).toHaveBeenCalledWith('a1')
    expect(after.state.read()).toEqual({ browsers: {}, deleting: [], setup: null })
  })

  // Its mark (notices.ts) says the agent was told its browser is ready: an agent that is gone has none.
  it('a delete removes the agent\'s told mark with its settings', async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.start('a2')
    r.state.update(s => { s.told = { a1: true, a2: true }; s.on = { a1: true, a2: true }; s.adopted = { a1: true } })
    await r.browsers.delete('a1')
    expect(Object.keys(r.state.read().browsers)).toEqual(['a2'])
    expect(r.state.read()).toMatchObject({ told: { a2: true }, on: { a2: true }, adopted: {} })
  })

  it('a delete removes the agent\'s hold', async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.start('a2')
    r.state.update(s => { s.held = { a1: true, a2: true } })
    await r.browsers.delete('a1')
    expect(r.state.read().held).toEqual({ a2: true })
  })

  // Its agent ended while the service could not hear it (its process and the core both restarted).
  it('stops every running browser its service does not want, keeps their profiles, and says why; a listing that fails stops nothing', async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.start('a2')
    await r.browsers.stopAllBut(agentId => agentId === 'a1')
    expect(r.containers.stop.mock.calls).toEqual([['a2']])
    expect(r.containers.remove).not.toHaveBeenCalled()
    expect(r.logged).toContain('agent browser a2: stopped, its agent is not here or its Browser is off')
    r.containers.running.mockRejectedValueOnce(new PodmanError('podman_failed', 'podman ps timed out after 30000 ms'))
    await r.browsers.stopAllBut(() => false)
    expect(r.containers.stop).toHaveBeenCalledTimes(1)
    expect(r.logged.at(-1)).toBe('agent browser: could not list running browsers · PodmanError PODMAN_FAILED')
  })

  it('startup keeps profiles until an explicit purge, and sweeps only unlisted containers', async () => {
    const settings = defaultSettings(host)
    writeFileSync(path, JSON.stringify({ browsers: { a1: settings, a2: settings }, deleting: [], setup: null }), { mode: 0o600 })
    const r = rig()
    r.containers.sweep.mockResolvedValue(2)
    await r.browsers.resume()
    expect(r.containers.remove).not.toHaveBeenCalled()
    expect(Object.keys(r.state.read().browsers)).toEqual(['a1', 'a2'])
    const listed = r.containers.sweep.mock.calls[0]![0]
    expect(listed('a1')).toBe(true)
    expect(listed('a2')).toBe(true)
    expect(listed('other')).toBe(false)
    r.state.update(state => { state.browsers.new = settings })
    expect(listed('new')).toBe(true)
    expect(r.logged).toEqual([expect.stringContaining('2')])
  })

  it('startup finishes only the purges already recorded', async () => {
    const settings = defaultSettings(host)
    writeFileSync(path, JSON.stringify({ browsers: { a1: settings, a2: settings }, deleting: ['a3'], setup: null }), { mode: 0o600 })
    const r = rig()
    await r.browsers.resume()
    expect(r.containers.remove.mock.calls).toEqual([['a3']])
    expect(r.containers.sweep).toHaveBeenCalledOnce()
    expect(Object.keys(r.state.read().browsers)).toEqual(['a1', 'a2'])
  })

  it('a sweep Podman cannot answer is logged', async () => {
    const r = rig()
    r.containers.sweep.mockRejectedValue(new PodmanError('podman_failed', 'podman ps failed: machine is not running'))
    await r.browsers.resume()
    expect(r.logged).toEqual(['agent browser: could not sweep containers · PodmanError PODMAN_FAILED'])
  })

  it('an unreadable state file removes nothing and is named', async () => {
    writeFileSync(path, '{"browsers": {')
    const r = rig()
    await r.browsers.resume()
    await r.browsers.start('a1')
    await r.browsers.delete('a1')
    await r.browsers.start('a2')
    expect(shown(r, 'a1')).toBe('none')
    expect(shown(r, 'a2')).toBe('failed/state_unreadable')
    for (const changes of [r.containers.start, r.containers.stop, r.containers.remove, r.containers.sweep, r.podman.startMachine]) {
      expect(changes).not.toHaveBeenCalled()
    }
    expect(readFileSync(path, 'utf8')).toBe('{"browsers": {')
    expect(r.measured).toContain('agent_browser_failed_state_unreadable')
    expect(r.logged).toContain('agent browser: the state file cannot be read; nothing is removed or started · PodmanError STATE_UNREADABLE')
  })

  it('saveSettings with a changed hash restarts the browser and keeps the volume; a human-input-only change does not', async () => {
    const r = rig()
    await r.browsers.start('a1')
    const humanOnly = { ...defaultSettings(host), humanSpeed: 'fast' as const }
    await r.browsers.saveSettings('a1', humanOnly)
    await settle()
    expect(r.containers.start).toHaveBeenCalledOnce()
    expect(r.browsers.settings('a1')).toEqual(humanOnly)
    const moved = { ...humanOnly, languages: 'en-US' }
    await r.browsers.saveSettings('a1', moved)
    await settle()
    expect(r.containers.start).toHaveBeenCalledTimes(2)
    expect(r.containers.start.mock.calls[1]![3]).toEqual(moved)
    expect(r.containers.remove).not.toHaveBeenCalled()
    expect(shown(r, 'a1')).toBe('ready')
    // Saved for an agent whose browser is not running: kept, and nothing starts.
    await r.browsers.saveSettings('a9', moved)
    await settle()
    expect(r.containers.start).toHaveBeenCalledTimes(2)
    expect(r.browsers.settings('a9')).toEqual(moved)
    expect(r.browsers.settings('a8')).toEqual(defaultSettings(host))
  })

  // The default became portrait (2026-11-12). A first start saves the defaults it ran with, so a browser that ever ran
  // keeps its landscape screen, and its container and profile stay as they are; only a first start takes portrait.
  it('a first start saves the portrait default; a browser an earlier default started keeps its screen', async () => {
    const before = { ...defaultSettings(host), screen: '1920x1080' as const }
    writeFileSync(path, JSON.stringify({ browsers: { a1: before }, deleting: [], setup: null }), { mode: 0o600 })
    const r = rig()
    await r.browsers.start('a1')
    expect(r.containers.start.mock.calls[0]![3]).toEqual(before)
    await r.browsers.start('a2')
    expect(r.containers.start.mock.calls[1]![3].screen).toBe('1080x1920')
    expect(r.state.read().browsers.a2!.screen).toBe('1080x1920')
    expect(r.state.read().browsers.a1).toEqual(before)
  })

  it("auto time zone uses the proxy's exit zone, and the machine's when the lookup fails", async () => {
    const r = rig()
    const zoneOf = async (agentId: string, settings: BrowserSettings) => {
      await r.browsers.saveSettings(agentId, settings)
      await r.browsers.start(agentId)
      return r.containers.start.mock.calls.at(-1)![4]
    }
    r.exitZone.mockResolvedValueOnce('Europe/Berlin')
    expect(await zoneOf('a1', { ...defaultSettings(host), proxy })).toBe('Europe/Berlin')
    expect(r.exitZone).toHaveBeenCalledWith(proxy)
    expect(r.logged).toEqual([])
    expect(await zoneOf('a2', { ...defaultSettings(host), proxy })).toBe('Asia/Ho_Chi_Minh')
    expect(r.logged).toEqual([expect.stringContaining('zone')])
    expect(r.logged.join('\n')).not.toContain(proxy.password)
    expect(await zoneOf('a3', defaultSettings(host))).toBe('Asia/Ho_Chi_Minh')
    expect(await zoneOf('a4', { ...defaultSettings(host), proxy, timeZone: 'America/New_York' })).toBe('America/New_York')
    expect(r.exitZone).toHaveBeenCalledTimes(2)
  })

  it('a dropped limit is counted', async () => {
    const r = rig()
    r.containers.start.mockImplementationOnce(async (agentId: string) => { r.running.add(agentId); return { limitsDropped: ['memory'] } })
    await r.browsers.start('a1')
    expect(r.measured).toEqual(['agent_browser_limit_dropped', 'agent_browser_start_ok'])
  })

  it('reconcile catches an exit the event stream missed', async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.start('a2')
    r.vanish('a1', 137)
    await r.browsers.reconcile()
    await settle()
    expect(shown(r, 'a1')).toBe('starting')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(shown(r, 'a1')).toBe('ready')
    expect(r.containers.start).toHaveBeenCalledTimes(3)
    r.containers.running.mockRejectedValueOnce(new PodmanError('podman_failed', 'podman ps timed out after 30000 ms'))
    await r.browsers.reconcile()
    expect(r.logged.at(-1)).toBe('agent browser: could not list running browsers · PodmanError PODMAN_FAILED')
  })

  it('a listing that keeps failing is logged once, until one works again', async () => {
    const r = rig()
    r.containers.running.mockRejectedValue(new PodmanError('podman_failed', 'podman ps failed: machine is not running'))
    for (let i = 0; i < 3; i++) await r.browsers.reconcile()
    expect(r.logged).toEqual(['agent browser: could not list running browsers · PodmanError PODMAN_FAILED'])
    r.containers.running.mockResolvedValueOnce([])
    await r.browsers.reconcile()
    await r.browsers.reconcile()
    expect(r.logged).toHaveLength(2)
  })
})

// #5080: an agent's command starts its own browser and answers what that start measured. A start measures Podman
// again after a failure, the command waits for that measure alone, and a failure carries what its fix needs.
describe('Browsers, measured for each start', () => {
  /** Whether [promise] has settled once the work before it had its turns. */
  const settledSoon = async (promise: Promise<unknown>) => {
    let settled = false
    void promise.then(() => { settled = true })
    await settle()
    return settled
  }

  // Decision 10: only the person's Start or Retry builds again an image whose build failed (image.ts). Setup runs at
  // their Install or Retry, so the starts it queues are theirs.
  it("the image is asked for as the person's by their Start, their Retry and setup's starts alone", async () => {
    const r = rig()
    await r.browsers.start('a1')
    expect(r.image).toHaveBeenLastCalledWith(false)
    await r.browsers.start('a1', { byPerson: true })
    expect(r.image).toHaveBeenLastCalledWith(true)
    await r.browsers.retry('a1')
    expect(r.image).toHaveBeenLastCalledWith(true)
    // The agent's retry.
    await r.browsers.start('a1', { fresh: true })
    expect(r.image).toHaveBeenLastCalledWith(false)
    r.crash('a1', 137)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(shown(r, 'a1')).toBe('ready')
    expect(r.image).toHaveBeenLastCalledWith(false)
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a2')
    r.availability.value = { state: 'ready' }
    await r.browsers.setUp()
    expect(shown(r, 'a2')).toBe('ready')
    expect(r.image).toHaveBeenLastCalledWith(true)
    expect(r.image).toHaveBeenCalledTimes(6)
  })

  it('a start measures unless the cached answer was ready; a fresh start always measures', async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.start('a2', { fresh: true })
    r.availability.value = { state: 'podman_old' }
    await r.browsers.start('a3')
    // The person's Retry of a failure that is not setup's.
    await r.browsers.retry('a3')
    expect(r.podman.available.mock.calls).toEqual([['unlessReady'], ['always'], ['unlessReady'], ['always']])
  })

  it("measured settles after the measure, never after the machine's start, the image or the container", async () => {
    const r = rig()
    const image = deferred<string>()
    r.image.mockReturnValueOnce(image.promise)
    const started = r.browsers.start('a1')
    expect(await settledSoon(r.browsers.measured('a1'))).toBe(true)
    expect(shown(r, 'a1')).toBe('starting')
    expect(r.containers.start).not.toHaveBeenCalled()
    image.resolve(IMAGE)
    await started
    // A stopped machine's start can take minutes: the browser shows starting all along.
    r.availability.value = { state: 'stopped' }
    const machine = deferred<void>()
    r.podman.startMachine.mockReturnValueOnce(machine.promise)
    const again = r.browsers.start('a2')
    expect(await settledSoon(r.browsers.measured('a2'))).toBe(true)
    expect(shown(r, 'a2')).toBe('starting')
    expect(r.containers.start).toHaveBeenCalledOnce()
    machine.resolve()
    await again
    expect(shown(r, 'a2')).toBe('ready')
  })

  // Settled before them, the agent's command answered `starting` over the limit, and its every retry `starting` again,
  // never the fix (e2e, #5080).
  it('measured settles once what runs and the browser limit were looked at, with what they found shown', async () => {
    const notListed = new PodmanError('podman_failed', 'podman ps failed: machine is not running')
    const cases: Array<[listed: (listing: ReturnType<typeof deferred<string[]>>) => void, failure: string]> = [
      // A 4 GB Podman machine, with room for one browser, runs another agent's.
      [listing => listing.resolve(['other']), 'failed/browser_limit'],
      // Podman answers its measure, and lists nothing, measured again or not.
      [listing => listing.reject(notListed), 'failed/podman_down'],
    ]
    for (const [listed, failure] of cases) {
      const r = rig()
      r.podman.memoryBytes.mockResolvedValue(4 * GiB)
      const listing = deferred<string[]>()
      r.containers.running.mockRejectedValue(notListed).mockReturnValueOnce(listing.promise)
      const started = r.browsers.start('a1')
      const measured = r.browsers.measured('a1')
      expect(await settledSoon(measured), failure).toBe(false)
      expect(shown(r, 'a1')).toBe('starting')
      listed(listing)
      await measured
      expect(shown(r, 'a1')).toBe(failure)
      await started
    }
  })

  // Podman's answer from before said ready, and its machine was removed since: shown as Podman not answering, the agent
  // was told to start a machine that is not there (e2e, #5080).
  it('a listing that fails after a measure Podman answered ready measures it again, and shows what it needs now', async () => {
    const r = rig()
    r.podman.available.mockImplementation(async fresh => (fresh === 'always' ? { state: 'needs_setup', cause: 'no_machine' } : { state: 'ready' }))
    r.containers.running.mockRejectedValueOnce(new PodmanError('podman_failed', 'podman ps failed: VM does not exist'))
    await r.browsers.start('a1')
    expect(r.browsers.state('a1')).toEqual({ state: 'failed', error: 'needs_setup', cause: 'no_machine', platform: 'darwin' })
    expect(r.podman.available.mock.calls).toEqual([['unlessReady'], ['always']])
    // Measured afresh already, it is not measured twice.
    const fresh = rig()
    fresh.containers.running.mockRejectedValueOnce(new PodmanError('podman_failed', 'podman ps failed: machine is not running'))
    await fresh.browsers.start('a1', { fresh: true })
    expect(shown(fresh, 'a1')).toBe('failed/podman_down')
    expect(fresh.podman.available.mock.calls).toEqual([['always']])
  })

  it('measured settles with the failure shown, cause, machine and platform with it', async () => {
    const r = rig()
    // The person's machine would not start: Podman lists it as the default.
    r.availability.value = { state: 'needs_setup', cause: 'wont_start', ownMachine: true }
    r.podman.machineName.mockReturnValue('podman-machine-default')
    const started = r.browsers.start('a1')
    await r.browsers.measured('a1')
    expect(r.browsers.state('a1')).toEqual({ state: 'failed', error: 'needs_setup', cause: 'wont_start', machine: 'podman-machine-default', platform: 'darwin' })
    // The frame is told the failure once, with all of it.
    expect(r.seen.get('a1')).toEqual(['starting', 'failed/needs_setup'])
    await started
  })

  it('platform is linux on Linux, absent on another platform and on a state that is not failed', async () => {
    for (const [platform, failure] of [
      ['linux', { state: 'failed', error: 'podman_memory', platform: 'linux' }],
      ['win32', { state: 'failed', error: 'podman_memory' }],
    ] as const) {
      const r = rig(platform)
      r.availability.value = { state: 'podman_memory' }
      await r.browsers.start('a1')
      expect(r.browsers.state('a1')).toEqual(failure)
    }
    const r = rig()
    const image = deferred<string>()
    r.image.mockReturnValueOnce(image.promise)
    const started = r.browsers.start('a1')
    await r.browsers.measured('a1')
    expect(r.browsers.state('a1')).toEqual({ state: 'starting' })
    image.resolve(IMAGE)
    await started
    expect(r.browsers.state('a1')).toEqual({ state: 'ready' })
  })

  it('measured settles at once with nothing queued, and for a start a stop superseded', async () => {
    const r = rig()
    expect(await settledSoon(r.browsers.measured('a1'))).toBe(true)
    const answer = deferred<Availability>()
    r.podman.available.mockReturnValueOnce(answer.promise)
    const started = r.browsers.start('a1')
    const measured = r.browsers.measured('a1')
    expect(await settledSoon(measured)).toBe(false)
    const stopped = r.browsers.stop('a1')
    expect(await settledSoon(measured)).toBe(true)
    answer.resolve({ state: 'ready' })
    await Promise.all([started, stopped])
    expect(shown(r, 'a1')).toBe('none')
    expect(r.containers.start).not.toHaveBeenCalled()
  })

  it('measured settles for a start that joins setup as it runs, which measures nothing', async () => {
    const r = rig()
    const run = deferred<void>()
    r.setup.run.mockImplementation(async () => { r.browsers.setupStep('installing'); return await run.promise })
    const setUp = r.browsers.setUp()
    const started = r.browsers.start('a1')
    expect(await settledSoon(r.browsers.measured('a1'))).toBe(true)
    expect(shown(r, 'a1')).toBe('setup/installing')
    expect(r.podman.available).not.toHaveBeenCalled()
    run.resolve()
    await Promise.all([setUp, started])
    expect(shown(r, 'a1')).toBe('ready')
  })

  it('measured follows the newest start', async () => {
    const r = rig()
    const first = deferred<Availability>()
    const image = deferred<string>()
    r.podman.available.mockReturnValueOnce(first.promise)
    r.image.mockReturnValueOnce(image.promise)
    const started = r.browsers.start('a1')
    // Another start, while the first still measures.
    r.availability.value = { state: 'podman_old' }
    const retried = r.browsers.start('a1', { fresh: true })
    const newest = r.browsers.measured('a1')
    first.resolve({ state: 'ready' })
    // The first start measured and waits for its image: the newest has not measured yet.
    expect(await settledSoon(newest)).toBe(false)
    image.resolve(IMAGE)
    await newest
    expect(shown(r, 'a1')).toBe('failed/podman_old')
    await Promise.all([started, retried])
  })

  // A command that waited for an older start, queued behind one that waits for its image, waited for the build.
  it('a stop settles every start still waiting to measure', async () => {
    const r = rig()
    const image = deferred<string>()
    r.image.mockReturnValueOnce(image.promise)
    const building = r.browsers.start('a1')
    await r.browsers.measured('a1')
    const older = r.browsers.start('a1')
    const olderMeasured = r.browsers.measured('a1')
    const newer = r.browsers.start('a1')
    const newerMeasured = r.browsers.measured('a1')
    const stopped = r.browsers.stop('a1')
    expect(await settledSoon(olderMeasured)).toBe(true)
    expect(await settledSoon(newerMeasured)).toBe(true)
    image.resolve(IMAGE)
    await Promise.all([building, older, newer, stopped])
    expect(shown(r, 'a1')).toBe('none')
    expect(r.containers.start).not.toHaveBeenCalled()
  })

  // Review Focus 5: the agent that fixed Podman after setup failed is told its next fix, not setup's stale line.
  it('a fresh measure replaces a setup failure', async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    r.setup.run.mockRejectedValueOnce(new PodmanError('podman_manual', 'No desktop session here to ask for the password'))
    await r.browsers.setUp()
    expect(shown(r, 'a1')).toBe('failed/podman_manual')
    // The agent installed Podman itself: what it needs now is a machine.
    r.availability.value = { state: 'needs_setup', cause: 'no_machine' }
    await r.browsers.start('a1', { fresh: true })
    const next = { state: 'failed', error: 'needs_setup', cause: 'no_machine', platform: 'darwin' }
    expect(r.browsers.state('a1')).toEqual(next)
    // Another agent's first start is told the same.
    await r.browsers.start('a2')
    expect(r.browsers.state('a2')).toEqual(next)
    expect(r.setup.run).toHaveBeenCalledOnce()
  })

  // Left waiting, the person's Install started its running browser a second time, and a failed setup showed over it.
  it('a start whose measure needs no setup waits for setup no more', async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    await r.browsers.start('a2')
    // a1's agent installed Podman and made its machine.
    r.availability.value = { state: 'ready' }
    await r.browsers.start('a1', { fresh: true })
    expect(shown(r, 'a1')).toBe('ready')
    r.setup.run.mockRejectedValueOnce(new PodmanError('podman_manual', 'No desktop session here to ask for the password'))
    await r.browsers.setUp()
    expect(shown(r, 'a1')).toBe('ready')
    expect(shown(r, 'a2')).toBe('failed/podman_manual')
    await r.browsers.setUp()
    expect(r.containers.start.mock.calls.map(call => call[0])).toEqual(['a1', 'a2'])
  })

  it('a setup that ends while a waiting browser measures still starts it', async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    const answer = deferred<Availability>()
    r.podman.available.mockReturnValueOnce(answer.promise)
    const retried = r.browsers.retry('a1')
    await settle()
    // The person's Install ends while the measure, begun before it, is still out.
    const setUp = r.browsers.setUp()
    await settle()
    answer.resolve({ state: 'needs_setup', cause: 'no_podman' })
    await Promise.all([retried, setUp])
    // The measure's answer, from before setup ended, is never shown: setup starts it next.
    expect(r.seen.get('a1')).toEqual(['starting', 'failed/needs_setup', 'starting', 'setup/building', 'starting', 'ready'])
    // Started, it waits for setup no more: another agent's Install that fails shows nothing over it, and one that ends
    // starts it no second time.
    r.setup.run.mockRejectedValueOnce(new PodmanError('podman_manual', 'No desktop session here to ask for the password'))
    await r.browsers.setUp()
    expect(shown(r, 'a1')).toBe('ready')
    await r.browsers.setUp()
    expect(r.containers.start).toHaveBeenCalledOnce()
    // Podman removed since: its next start is told what it needs.
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1', { fresh: true })
    expect(shown(r, 'a1')).toBe('failed/needs_setup')
  })

  // Its own start, whose measure found Podman ready, started the browser; then the start setup had queued for it when it
  // took it from the wait started it a second time, a running browser taken down under its agent (review, #5080).
  it('a setup that ends while a waiting browser measures, and the measure finds Podman ready, starts it once', async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    const answer = deferred<Availability>()
    r.podman.available.mockReturnValueOnce(answer.promise)
    const retried = r.browsers.retry('a1')
    await settle()
    // The person's Install ends while the measure, begun before it, is still out.
    const setUp = r.browsers.setUp()
    await settle()
    answer.resolve({ state: 'ready' })
    await Promise.all([retried, setUp])
    expect(r.containers.start).toHaveBeenCalledOnce()
    expect(r.seen.get('a1')).toEqual(['starting', 'failed/needs_setup', 'starting', 'setup/building', 'starting', 'ready'])
  })

  it("the person's Retry of a failure measured since setup measures again, and runs no setup", async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    // Installed since, on a machine with too little memory: setup cannot fix that.
    r.availability.value = { state: 'podman_memory' }
    await r.browsers.start('a1', { fresh: true })
    expect(shown(r, 'a1')).toBe('failed/podman_memory')
    await r.browsers.retry('a1')
    expect(r.setup.run).not.toHaveBeenCalled()
    expect(r.podman.available.mock.calls.at(-1)).toEqual(['always'])
  })

  it("setup whose machine won't start names that cause, and the frame is told the new fix", async () => {
    const r = rig()
    r.availability.value = { state: 'needs_setup', cause: 'no_podman' }
    await r.browsers.start('a1')
    // Setup installed Podman and made the person's default machine, which then would not start.
    r.setup.run.mockRejectedValueOnce(new PodmanError('needs_setup', 'podman machine start failed: the VM did not boot', undefined, 'wont_start'))
    await r.browsers.setUp()
    expect(r.browsers.state('a1')).toEqual({ state: 'failed', error: 'needs_setup', cause: 'wont_start', platform: 'darwin' })
    expect(r.seen.get('a1')).toEqual(['starting', 'failed/needs_setup', 'failed/needs_setup'])
  })
})

// Decision 19: a browser's container, network, volume and secret are named by the profile its entry keeps, and the
// entry moves with its pane to the agent that replaces the one that ended there.
describe('Browsers, named by a profile', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const named = (r: ReturnType<typeof rig>) => r.containers.start.mock.calls.map(call => call.slice(0, 2))
  /** Every call Browsers made to Podman or Containers. */
  const podmanCalls = (r: ReturnType<typeof rig>) => [...Object.values(r.podman), ...Object.values(r.containers)]
    .reduce((sum, fn) => sum + (vi.isMockFunction(fn) ? fn.mock.calls.length : 0), 0)

  it("a browser with no profile in its entry is named by its agent's id", async () => {
    const r = rig()
    await r.browsers.start('a1')
    expect(named(r)).toEqual([['a1', 'a1']])
    expect(r.containers.ready).toHaveBeenCalledWith('a1')
    // The file of a browser that never moved is byte for byte what an older CLI writes.
    expect(readFileSync(path, 'utf8')).not.toContain('profile')
    expect(r.browsers.profile('a1')).toBe('a1')
    expect(r.browsers.profile('a9')).toBe('a9')
    await r.browsers.stop('a1')
    expect(r.containers.stop.mock.calls).toEqual([['a1']])
    await r.browsers.delete('a1')
    expect(r.containers.remove.mock.calls).toEqual([['a1']])
  })

  it("a move gives the new agent the entry and the profile, takes the previous agent's entry and told mark, and touches no volume", async () => {
    const r = rig()
    const kept = { ...defaultSettings(host), screen: '1366x768' as const, timeZone: 'Europe/Berlin', proxy }
    await r.browsers.saveSettings('a1', kept)
    await r.browsers.start('a1')
    const secretId = r.state.read().browsers.a1!.proxy as { secretId?: string }
    r.state.update(s => { s.told = { a1: true, a2: true }; s.on = { a1: true, a2: true } })
    expect(await r.browsers.move('a1', 'b1')).toBe(true)
    const saved = r.state.read()
    expect(Object.keys(saved.browsers)).toEqual(['b1'])
    expect(saved.browsers.b1).toEqual({ ...kept, proxy: { ...proxy, secretId: secretId.secretId }, profile: 'a1' })
    expect(saved.told).toEqual({ a2: true })
    // Its Browser being on goes with it, and the flag the previous agent's row may still carry is never taken in after.
    expect(saved.on).toEqual({ a2: true, b1: true })
    expect(saved.adopted).toEqual({ a1: true, b1: true })
    expect(r.containers.remove).not.toHaveBeenCalled()
    // One line, with nothing of the settings in it.
    expect(r.logged).toEqual(['agent browser b1: took the browser of a1'])
    // The new agent's browser runs on the profile that moved, under its own label, with the settings that moved.
    await r.browsers.start('b1')
    expect(named(r).at(-1)).toEqual(['b1', 'a1'])
    expect(r.containers.start.mock.calls.at(-1)![3]).toEqual(kept)
    expect(r.containers.start.mock.calls.at(-1)![5]).toBe(secretId.secretId)
    expect(r.containers.ready).toHaveBeenLastCalledWith('a1')
    expect(shown(r, 'b1')).toBe('ready')
    expect(r.browsers.profile('b1')).toBe('a1')
  })

  // The person's Stop holds the profile it stopped (#5080): the new agent in the pane must not start it with its first
  // command.
  it('a move takes the hold to the new agent and clears it from the previous one', async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.stop('a1')
    r.state.update(s => { s.held = { a1: true, a2: true } })
    expect(await r.browsers.move('a1', 'b1')).toBe(true)
    expect(r.state.read().held).toEqual({ a2: true, b1: true })
  })

  it('a move that does not happen moves no hold', async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.stop('a1')
    await r.browsers.saveSettings('b1', defaultSettings(host))
    r.state.update(s => { s.held = { a1: true } })
    expect(await r.browsers.move('a1', 'b1')).toBe(false)
    expect(r.state.read().held).toEqual({ a1: true })
  })

  it('a moved entry moves again and keeps its first profile', async () => {
    const r = rig()
    await r.browsers.start('a1')
    expect(await r.browsers.move('a1', 'b1')).toBe(true)
    expect(await r.browsers.move('b1', 'c1')).toBe(true)
    expect(r.state.read().browsers).toEqual({ c1: { ...defaultSettings(host), profile: 'a1' } })
    expect(r.browsers.profile('c1')).toBe('a1')
    expect(r.logged).toEqual(['agent browser b1: took the browser of a1', 'agent browser c1: took the browser of b1'])
  })

  it("a move stops the previous agent's browser first when it runs, and makes no Podman call when it does not", async () => {
    const r = rig()
    await r.browsers.start('a1')
    let entriesAtStop: string[] = []
    r.containers.stop.mockImplementationOnce(async (profile: string) => {
      entriesAtStop = Object.keys(r.state.read().browsers)
      r.running.delete(profile)
    })
    expect(await r.browsers.move('a1', 'b1')).toBe(true)
    expect(r.containers.stop.mock.calls).toEqual([['a1']])
    expect(entriesAtStop).toEqual(['a1'])
    expect(shown(r, 'a1')).toBe('none')
    expect(r.seen.get('a1')!.at(-1)).toBe('none')
    expect(r.closed).toEqual(['a1'])
    expect(r.running.size).toBe(0)
    // b1 never started the browser it was handed: nothing of it runs, and its move asks Podman nothing.
    const before = podmanCalls(r)
    expect(await r.browsers.move('b1', 'c1')).toBe(true)
    expect(podmanCalls(r)).toBe(before)
    expect(r.closed).toEqual(['a1'])
  })

  it('a stop that fails is logged and the entry still moves', async () => {
    const r = rig()
    await r.browsers.start('a1')
    r.containers.stop.mockRejectedValueOnce(new PodmanError('podman_failed', 'podman rm timed out after 30000 ms'))
    expect(await r.browsers.move('a1', 'b1')).toBe(true)
    expect(r.logged).toEqual(['agent browser a1: the browser that moved was not stopped · PodmanError PODMAN_FAILED', 'agent browser b1: took the browser of a1'])
    expect(Object.keys(r.state.read().browsers)).toEqual(['b1'])
    expect(shown(r, 'a1')).toBe('none')
  })

  it('a move with no entry, of an agent being deleted, or to an agent that has an entry, changes nothing and answers false', async () => {
    const r = rig()
    expect(await r.browsers.move('a1', 'b1')).toBe(false)
    expect(r.state.read().browsers).toEqual({})
    // b2 has its own (call 25): a2 keeps its running browser, and b2 its settings.
    await r.browsers.start('a2')
    await r.browsers.saveSettings('b2', { ...defaultSettings(host), screen: '1366x768' as const })
    // a3's delete is recorded and its removal failed: it is finished at the next service start.
    await r.browsers.start('a3')
    r.containers.remove.mockRejectedValueOnce(new PodmanError('podman_failed', 'podman rm timed out after 30000 ms'))
    await r.browsers.delete('a3')
    const before = readFileSync(path, 'utf8')
    const calls = podmanCalls(r)
    expect(await r.browsers.move('a2', 'b2')).toBe(false)
    expect(await r.browsers.move('a2', 'a2')).toBe(false)
    expect(await r.browsers.move('a3', 'b3')).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe(before)
    expect(podmanCalls(r)).toBe(calls)
    expect(shown(r, 'a2')).toBe('ready')
    expect(r.logged.join('\n')).not.toContain('took the browser')
  })

  it('a save for the new agent while the previous browser stops is kept, and nothing moves', async () => {
    const r = rig()
    await r.browsers.start('a1')
    const stopping = deferred<void>()
    r.containers.stop.mockImplementationOnce(async () => await stopping.promise)
    const moved = r.browsers.move('a1', 'b1')
    await settle()
    const own = { ...defaultSettings(host), screen: '1366x768' as const }
    await r.browsers.saveSettings('b1', own)
    stopping.resolve()
    expect(await moved).toBe(false)
    expect(r.state.read().browsers).toEqual({ a1: defaultSettings(host), b1: own })
  })

  it('a destination Stop during the old container wait keeps the moved profile off', async () => {
    const r = rig()
    await r.browsers.start('a1')
    r.state.update(s => { s.on = { a1: true }; s.adopted = { b1: true } })
    const entered = deferred<void>(), release = deferred<void>()
    r.containers.stop.mockImplementationOnce(async () => { entered.resolve(); await release.promise })
    const moved = r.browsers.move('a1', 'b1')
    await entered.promise
    // The person's Stop of the new agent holds it (services/agentBrowser.ts), and the move keeps that hold.
    r.state.update(s => { delete s.on?.b1; s.held = { b1: true } })
    const stopped = r.browsers.stop('b1')
    release.resolve()
    expect(await moved).toBe(true)
    await stopped
    expect(r.state.read().browsers.b1).toMatchObject({ profile: 'a1' })
    expect(r.state.read().on).toEqual({})
    expect(r.state.read().held).toEqual({ b1: true })
    expect(shown(r, 'b1')).toBe('none')
  })

  it('a move that cannot write the state file rejects, and both entries are as they were', async () => {
    const r = rig()
    await r.browsers.start('a1')
    const before = readFileSync(path, 'utf8')
    vi.spyOn(r.state, 'update').mockImplementationOnce(() => { throw new Error("EACCES: permission denied, open 'agent-browser.json.tmp'") })
    await expect(r.browsers.move('a1', 'b1')).rejects.toThrow('EACCES')
    expect(readFileSync(path, 'utf8')).toBe(before)
    expect(r.browsers.profile('a1')).toBe('a1')
    expect(r.browsers.profile('b1')).toBe('b1')
    // Nothing moved, and a1's queue goes on: its browser comes back on its own profile.
    await r.browsers.start('a1')
    expect(named(r).at(-1)).toEqual(['a1', 'a1'])
    expect(shown(r, 'a1')).toBe('ready')
  })

  it('a move waits for the work already queued for either agent', async () => {
    const r = rig()
    await r.browsers.start('a1')
    // a1's stop, asked first, finishes first.
    const stopping = deferred<void>()
    r.containers.stop.mockImplementationOnce(async (profile: string) => { await stopping.promise; r.running.delete(profile) })
    const stopped = r.browsers.stop('a1')
    let answered: boolean | undefined
    const moved = r.browsers.move('a1', 'b1').then(result => { answered = result })
    await settle()
    expect(answered).toBeUndefined()
    stopping.resolve()
    await Promise.all([stopped, moved])
    expect(answered).toBe(true)
    // A start of the new agent, asked first, finishes first: b1 made its own entry, and keeps it.
    const build = deferred<string>()
    r.image.mockReturnValueOnce(build.promise)
    const started = r.browsers.start('c1')
    await settle()
    answered = undefined
    const second = r.browsers.move('b1', 'c1').then(result => { answered = result })
    await settle()
    expect(answered).toBeUndefined()
    build.resolve(IMAGE)
    await Promise.all([started, second])
    expect(answered).toBe(false)
    expect(shown(r, 'c1')).toBe('ready')
    expect(Object.keys(r.state.read().browsers).sort()).toEqual(['b1', 'c1'])
  })

  // Review Focus 10: the previous agent, resumed after its browser moved, and its person presses Start.
  it("the previous agent's next start gets a profile of its own: the moved volume is not mounted for it, and its stop and its delete remove nothing named by its id", async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.move('a1', 'b1')
    await r.browsers.start('b1')
    r.containers.stop.mockClear()
    expect(r.browsers.profile('a1')).toBeNull()
    // Its id names b1's browser now: a stop before its own start has nothing to stop.
    await r.browsers.stop('a1')
    expect(r.containers.stop).not.toHaveBeenCalled()
    await r.browsers.start('a1')
    const [agentId, profile] = named(r).at(-1)!
    expect(agentId).toBe('a1')
    expect(profile).toMatch(UUID)
    expect(r.state.read().browsers.a1).toEqual({ ...defaultSettings(host), profile })
    expect(r.browsers.profile('a1')).toBe(profile)
    expect(r.containers.ready).toHaveBeenLastCalledWith(profile)
    expect(shown(r, 'a1')).toBe('ready')
    await r.browsers.stop('a1')
    await r.browsers.delete('a1')
    expect(r.containers.stop.mock.calls).toEqual([[profile]])
    expect(r.containers.remove.mock.calls).toEqual([[profile]])
    // b1's browser runs on, on the volume it was handed.
    expect(shown(r, 'b1')).toBe('ready')
    expect(r.running.has('b1')).toBe(true)
    expect(r.state.read().browsers.b1!.profile).toBe('a1')
  })

  it("a delete removes the volume of the agent's own profile, and a delete of the new agent removes the moved one", async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.start('a2')
    await r.browsers.move('a1', 'b1')
    await r.browsers.delete('a2')
    await r.browsers.delete('b1')
    expect(r.containers.remove.mock.calls).toEqual([['a2'], ['a1']])
    expect(r.state.read().browsers).toEqual({})
    expect(r.state.read().deleting).toEqual([])
  })

  it('a delete of an agent with no entry whose id is another\'s profile removes nothing in Podman', async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.move('a1', 'b1')
    const calls = podmanCalls(r)
    await r.browsers.delete('a1')
    expect(podmanCalls(r)).toBe(calls)
    expect(r.state.read().deleting).toEqual([])
    // Nor at the next service start, from a delete recorded before it was cut off.
    r.state.update(s => { s.deleting.push('a1') })
    const after = rig()
    await after.browsers.resume()
    expect(after.containers.remove).not.toHaveBeenCalled()
    expect(r.state.read().deleting).toEqual([])
    expect(Object.keys(r.state.read().browsers)).toEqual(['b1'])
    expect(r.browsers.profile('b1')).toBe('a1')
  })

  it('settings never show the profile, and a save keeps it', async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.move('a1', 'b1')
    expect(r.browsers.settings('b1')).toEqual(defaultSettings(host))
    expect(r.browsers.settings('b1')).not.toHaveProperty('profile')
    const next = { ...defaultSettings(host), languages: 'en-US' }
    await r.browsers.saveSettings('b1', next)
    expect(r.state.read().browsers.b1).toEqual({ ...next, profile: 'a1' })
    expect(r.browsers.settings('b1')).not.toHaveProperty('profile')
    await r.browsers.saveSettings('b1', { ...next, proxy })
    await r.browsers.start('b1')
    // What the container is made with, and labelled by, is the person's settings alone.
    expect(r.containers.start.mock.calls.at(-1)![3]).toEqual({ ...next, proxy })
    expect(r.containers.start.mock.calls.at(-1)![3]).not.toHaveProperty('profile')
    expect(r.state.read().browsers.b1!.profile).toBe('a1')
  })

  it("a save while off for an agent whose id is another's profile makes its entry with a profile of its own", async () => {
    const r = rig()
    await r.browsers.start('a1')
    await r.browsers.move('a1', 'b1')
    await r.browsers.saveSettings('a1', defaultSettings(host))
    const own = r.state.read().browsers.a1!.profile
    expect(own).toMatch(UUID)
    expect(r.browsers.profile('a1')).toBe(own)
    await r.browsers.saveSettings('a1', { ...defaultSettings(host), screen: '1366x768' as const })
    expect(r.state.read().browsers.a1!.profile).toBe(own)
    // Any other new entry has none, as before.
    await r.browsers.saveSettings('a2', defaultSettings(host))
    expect(r.state.read().browsers.a2).not.toHaveProperty('profile')
  })
})
