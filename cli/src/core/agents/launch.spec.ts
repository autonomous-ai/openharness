import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareResume } from '../../engines/resumePreparation.js'
import { bringPiSessionHome } from '../../lib/piSessionHome.js'
import { hashOf } from '../../lib/log.js'
import type { GridLaunchAnswer, GridLaunchOverride, GridLaunchRequest } from '../../lib/gridLaunchWire.js'
import { dropPermissionFlagIfUnsupported } from '../../lib/engineLaunch.js'
import { buildLaunchOverrides, type LaunchOverrides, type LaunchOverridesDeps } from '../../lib/launchOverrides.js'
import { loadEngine } from '../../engines/inProcess.js'
import { prepareInstructionWrites } from '../../scm/launch.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { EngineReadError } from '../../engines/worker/protocol.js'
import { restartAnswer, RESTART_CAPABILITIES, RESTART_IN_FLIGHT, RESTART_QUEUED, RESTART_READ, RESTART_REPLY_BYTES,
  RESTART_VERSION, RESTART_WAIT_MS, type RestartAsk } from '../../engines/worker/restartProtocol.js'
import { createSnapshotTransport } from '../engines/snapshotTransport.js'
import { createLaunchHelpers, gridLaunchThrough, type LaunchHelperDeps } from './launch.js'

vi.mock('../../engines/resumePreparation.js', async (real) => ({ ...await real<object>(), prepareResume: vi.fn(async () => ({ repairedItems: 0 })) }))
vi.mock('../../lib/piSessionHome.js', () => ({ bringPiSessionHome: vi.fn(() => null) }))
vi.mock('../../lib/engineLaunch.js', async (real) => ({ ...await real<object>(), dropPermissionFlagIfUnsupported: vi.fn() }))
// OpenCode's version is its own code, loaded for an OpenCode relaunch alone; a test may say it could not be.
vi.mock('../../engines/inProcess.js', async (real) => {
  const actual = await real<typeof import('../../engines/inProcess.js')>()
  return { ...actual, loadEngine: vi.fn(actual.loadEngine) }
})
vi.mock('../../scm/launch.js', async (real) => {
  const actual = await real<typeof import('../../scm/launch.js')>()
  return { ...actual, prepareInstructionWrites: vi.fn(async () => {}) }
})
vi.mock('../../lib/launchOverrides.js', async (real) => ({ ...await real<object>(), buildLaunchOverrides: vi.fn(async () => ({ ok: true })) }))

/** The operation's hold, which these cases never let go of. */
const held = () => true
const session = (over: Partial<RegisteredSession> = {}): RegisteredSession =>
  ({ agentId: 'a1', sessionId: 's1', engine: 'claude', cwd: '/work', dsh: 'blender', dshRuntime: null, agent: 'reviewer', ...over }) as RegisteredSession

function setup() {
  const deps: LaunchHelperDeps = {
    authority: () => () => true,
    prepareApiTools: vi.fn(),
    launchOverridesDeps: { marker: 'deps' } as unknown as LaunchOverridesDeps,
    setGridLaunch: vi.fn(() => true),
    prepareResume,
    readRunning: vi.fn(async () => null),
    runningHosted: () => true,
  }
  return { deps, helpers: createLaunchHelpers(deps) }
}

/** A row whose engine runs a conversation of its own, as a restart finds it. */
const running = (over: Partial<RegisteredSession> = {}): RegisteredSession =>
  session({ transcriptPath: '/projects/-work/s1.jsonl', cliVersion: '2.1.357', ...over })
/** The restart read as main.ts wires it: the real transport, and [worker] for the engine worker's link. */
function restartReads(worker: (method: string) => Promise<Record<string, unknown>>) {
  const call = vi.fn((_service: string, method: string, _payload: Record<string, unknown>, _waitMs: number) => worker(method))
  const transport = createSnapshotTransport({ call }, { version: RESTART_VERSION, capabilities: RESTART_CAPABILITIES, capability: 'restart',
    inFlight: RESTART_IN_FLIGHT, queued: RESTART_QUEUED, waitMs: RESTART_WAIT_MS, replyBytes: RESTART_REPLY_BYTES })
  transport.connected('engine-claude')
  const readRunning = (engine: string, ask: RestartAsk) => transport.read(engine, RESTART_READ, waitMs => ({ ...ask, waitMs }), answer => restartAnswer(engine, answer))
  return { call, readRunning }
}
const capable = async (method: string): Promise<Record<string, unknown> | null> =>
  method === RESTART_CAPABILITIES ? { version: RESTART_VERSION, restart: RESTART_VERSION, engine: 'claude' } : null
const lines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map(([line]) => String(line).replace(/ \d+ ms$/, ' N ms'))

describe('relaunch helpers', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })

  it('delegates repair to the injected coordinator without reading history in launch helpers', async () => {
    const { deps } = setup()
    const repair = vi.fn(async () => ({ repairedItems: 0, unrepaired: 'unavailable' as const }))
    const helpers = createLaunchHelpers({ ...deps, prepareResume: repair } as LaunchHelperDeps)
    const codex = session({ engine: 'codex' })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await helpers.prepareSessionResume(codex, held)).toBe(false)
    expect(repair).toHaveBeenCalledWith(codex, held)
    expect(prepareResume).not.toHaveBeenCalled()
  })

  it('preserves an unknown native permission observation as a launch hold', async () => {
    const { helpers } = setup()
    vi.mocked(dropPermissionFlagIfUnsupported).mockResolvedValueOnce({ choice: { bypassPermission: false }, droppedFlag: null, nativeHold: 'Waiting for help.' })
    expect(await helpers.downgradedPermission(session(), true, 'restore')).toEqual({ bypassPermission: false, nativeHold: 'Waiting for help.' })
  })

  it('rejects preparation that was already revoked before dispatch', async () => {
    const { deps } = setup()
    deps.authority = () => () => false
    expect(await createLaunchHelpers(deps).relaunchOverrides(session())).toMatchObject({ error: 'AGENT_CHANGED' })
    expect(buildLaunchOverrides).not.toHaveBeenCalled()
    expect(prepareInstructionWrites).not.toHaveBeenCalled()
  })

  it('keeps the caller authority separate and does not write after a cancelled preparation reply', async () => {
    const { deps, helpers } = setup()
    expect(await helpers.relaunchOverrides(session(), session(), () => false)).toMatchObject({ error: 'AGENT_CHANGED' })
    expect(buildLaunchOverrides).not.toHaveBeenCalled()
    vi.mocked(buildLaunchOverrides).mockResolvedValueOnce({ ok: false, error: 'AGENT_CHANGED', detail: 'revoked' })
    expect(await helpers.relaunchOverrides(session())).toMatchObject({ error: 'AGENT_CHANGED' })
    expect(prepareInstructionWrites).not.toHaveBeenCalled()
    expect(deps.prepareApiTools).not.toHaveBeenCalled()
  })

  it.each(['service', 'SCM'] as const)('a Stop or rebind during %s cannot redirect deferred instructions', async stage => {
    const { deps } = setup()
    let allowed = true
    deps.authority = () => () => allowed
    const row = session()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    if (stage === 'service') vi.mocked(buildLaunchOverrides).mockImplementationOnce(async () => { await gate; return { ok: true } as never })
    else vi.mocked(prepareInstructionWrites).mockImplementationOnce(async () => { await gate })
    const result = createLaunchHelpers(deps).relaunchOverrides(row)
    await vi.waitFor(() => expect(stage === 'service' ? buildLaunchOverrides : prepareInstructionWrites).toHaveBeenCalled())
    row.cwd = '/replacement'; row.engine = 'codex'
    allowed = false
    release()
    expect(await result).toMatchObject({ error: 'AGENT_CHANGED' })
    expect(deps.prepareApiTools).not.toHaveBeenCalled()
    if (stage === 'service') expect(prepareInstructionWrites).not.toHaveBeenCalled()
    else expect(prepareInstructionWrites).toHaveBeenCalledExactlyOnceWith('/work')
  })

  it.each(['store', 'models'])('leaves instruction files alone while %s is unavailable', async unavailable => {
    const { deps, helpers } = setup()
    const refused = { ok: false as const, error: 'SERVICE_UNAVAILABLE', detail: 'Waiting for preparation.', unavailable }
    vi.mocked(buildLaunchOverrides).mockResolvedValueOnce(refused)
    expect(await helpers.relaunchOverrides(session())).toEqual(refused)
    expect(prepareInstructionWrites).not.toHaveBeenCalled()
    expect(deps.prepareApiTools).not.toHaveBeenCalled()
  })

  it('relaunches with eager control when optional OpenCode code cannot load', async () => {
    const { deps, helpers } = setup()
    vi.mocked(loadEngine).mockImplementation(() => new Promise(() => {}))
    expect(await helpers.relaunchOverrides(session({ engine: 'opencode' }))).toEqual({ ok: true })
    expect(await helpers.relaunchOverrides(session())).toEqual({ ok: true })
    expect(prepareInstructionWrites).toHaveBeenCalledWith('/work')
    expect(deps.prepareApiTools).toHaveBeenCalledWith('/work', 'opencode')
    expect(loadEngine).not.toHaveBeenCalled()
  })

  it('rebuilds a launch from the row: its DSH, folder and named agent, whatever the source adds', async () => {
    const { deps, helpers } = setup()
    expect(await helpers.relaunchOverrides(session())).toEqual({ ok: true })
    expect(deps.prepareApiTools).toHaveBeenCalledWith('/work', 'claude')
    expect(buildLaunchOverrides).toHaveBeenLastCalledWith(deps.launchOverridesDeps, 'claude', expect.objectContaining({
      dsh: 'blender', dshRuntime: null, cwd: '/work', agent: 'reviewer', gridLaunch: null,
    }), 'a1', expect.any(Function), undefined)
    const grid = { networkId: 'grid-1', networkName: 'Home grid' }
    await helpers.relaunchOverrides(session({ dsh: undefined, dshRuntime: undefined, agent: undefined } as Partial<RegisteredSession>), { gridLaunch: grid } as never)
    expect(buildLaunchOverrides).toHaveBeenLastCalledWith(deps.launchOverridesDeps, 'claude', expect.objectContaining({ dsh: null, agent: null, startedBy: null, gridLaunch: grid }), 'a1', expect.any(Function), undefined)
  })

  it('carries the row\'s launch flags into the build, so restart, restore and retarget all apply them', async () => {
    const { deps, helpers } = setup()
    await helpers.relaunchOverrides(session({ launchArgs: ['--chrome'] }))
    expect(buildLaunchOverrides).toHaveBeenLastCalledWith(deps.launchOverridesDeps, 'claude', expect.objectContaining({ launchArgs: ['--chrome'] }), 'a1', expect.any(Function), undefined)
    // A retarget's source does not carry them; the row's still do.
    await helpers.relaunchOverrides(session({ launchArgs: ['--chrome'] }), { gridLaunch: null } as never)
    expect(buildLaunchOverrides).toHaveBeenLastCalledWith(deps.launchOverridesDeps, 'claude', expect.objectContaining({ launchArgs: ['--chrome'] }), 'a1', expect.any(Function), undefined)
  })

  it('keeps who started it from the row, so a harness another agent started keeps its pull request line', async () => {
    const { deps, helpers } = setup()
    const grid = { networkId: 'grid-1', networkName: 'Home grid' }
    // A retarget's source is the new grid alone: who started the harness is still the row's.
    await helpers.relaunchOverrides(session({ startedBy: 'agent' }), { gridLaunch: grid } as never)
    expect(buildLaunchOverrides).toHaveBeenLastCalledWith(deps.launchOverridesDeps, 'claude', expect.objectContaining({ startedBy: 'agent', gridLaunch: grid }), 'a1', expect.any(Function), undefined)
  })

  it("a relaunch from another source keeps the row's --local folder", async () => {
    const { deps, helpers } = setup()
    const row = session({ engine: 'openclaw', openclawLocal: '/runs/one' })
    await helpers.relaunchOverrides(row, { gridLaunch: null } as never)
    expect(buildLaunchOverrides).toHaveBeenLastCalledWith(deps.launchOverridesDeps, 'openclaw', expect.objectContaining({ openclawLocal: '/runs/one' }), 'a1', expect.any(Function), undefined)
    await helpers.relaunchOverrides(row, { openclawLocal: null } as never)
    expect(buildLaunchOverrides).toHaveBeenLastCalledWith(deps.launchOverridesDeps, 'openclaw', expect.objectContaining({ openclawLocal: '/runs/one' }), 'a1', expect.any(Function), undefined)
    await helpers.relaunchOverrides(session({ engine: 'openclaw' }))
    expect(buildLaunchOverrides).toHaveBeenLastCalledWith(deps.launchOverridesDeps, 'openclaw', expect.objectContaining({ openclawLocal: null }), 'a1', expect.any(Function), undefined)
  })

  it('records the web-search decision a relaunch made, when it made one', () => {
    const { deps, helpers } = setup()
    helpers.refreshGridWebSearch('a1', {} as LaunchOverrides)
    expect(deps.setGridLaunch).not.toHaveBeenCalled()
    const record = { networkId: 'grid-1' }
    helpers.refreshGridWebSearch('a1', { gridLaunchRecord: record } as unknown as LaunchOverrides)
    expect(deps.setGridLaunch).toHaveBeenCalledWith('a1', record)
  })

  it('retains an imported Hermes profile for every relaunch, without applying it after an engine change', async () => {
    const { helpers } = setup()
    const externalResume = { request: { engine: 'hermes' }, session: { launchArgs: ['-p', 'work'] }, phase: 'admitted' } as unknown as RegisteredSession['externalResume']
    vi.mocked(buildLaunchOverrides).mockResolvedValueOnce({ ok: true, overrides: { extraArgs: ['--fixture'] } as LaunchOverrides })
    expect(await helpers.relaunchOverrides(session({ engine: 'hermes', externalResume }))).toMatchObject({ ok: true, overrides: { extraArgs: ['--fixture', '-p', 'work'] } })
    expect(await helpers.relaunchOverrides(session({ engine: 'claude', externalResume }))).toEqual({ ok: true })
    vi.mocked(buildLaunchOverrides).mockResolvedValueOnce({ ok: true, overrides: { extraArgs: [] } as unknown as LaunchOverrides })
    expect(await helpers.relaunchOverrides(session({ engine: 'hermes', externalResume: { ...externalResume!, session: undefined } }))).toMatchObject({ ok: true, overrides: { extraArgs: [] } })
    vi.mocked(buildLaunchOverrides).mockResolvedValueOnce({ ok: false, error: 'SERVICE_UNAVAILABLE', detail: 'unavailable' })
    expect(await helpers.relaunchOverrides(session({ engine: 'hermes', externalResume }))).toMatchObject({ ok: false })
  })

  it('drops a permission flag the engine no longer takes, says so, and keeps the pane', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { helpers } = setup()
    vi.mocked(dropPermissionFlagIfUnsupported).mockResolvedValueOnce({ choice: { bypassPermission: false }, droppedFlag: '--permission-mode' } as never)
    expect(await helpers.downgradedPermission(session({ permissionMode: 'plan' } as Partial<RegisteredSession>), true, 'restart')).toEqual({ bypassPermission: false })
    expect(dropPermissionFlagIfUnsupported).toHaveBeenCalledWith('claude', { permissionMode: 'plan', bypassPermission: true }, undefined, undefined)
    expect(String(warn.mock.calls[0][0])).toContain('does not take --permission-mode · starting in Ask · update claude to get plan back')
    vi.mocked(dropPermissionFlagIfUnsupported).mockResolvedValueOnce({ choice: { bypassPermission: true }, droppedFlag: '--dangerously-skip-permissions' } as never)
    await helpers.downgradedPermission(session(), true, 'retarget')
    expect(String(warn.mock.calls[1][0])).toContain('to get Auto back')
    vi.mocked(dropPermissionFlagIfUnsupported).mockResolvedValueOnce({ choice: { permissionMode: 'plan' }, droppedFlag: null } as never)
    expect(await helpers.downgradedPermission(session(), false, 'restore')).toEqual({ permissionMode: 'plan' })
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('repairs a Codex rollout for resume and moves the tail to its new length', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, helpers } = setup()
    // Only Codex declares a repair, and the log line names what it repaired in its words.
    const codex = session({ engine: 'codex' })
    // It says whether the history was replaced: a resume then proves the new file, and otherwise the one it proved.
    expect(await helpers.prepareSessionResume(codex, held)).toBe(false)
    vi.mocked(prepareResume).mockResolvedValueOnce({ repairedItems: 3, repairedBytes: 1_234, backupPath: '/b/rollout.bak' })
    expect(await helpers.prepareSessionResume(codex, held)).toBe(true)
    vi.mocked(prepareResume).mockResolvedValueOnce({ repairedItems: 1, backupPath: '/b/rollout.bak' })
    await helpers.prepareSessionResume(codex, held)
    expect(log.mock.calls.map(([line]) => String(line))).toEqual([
      '[resume] repaired 3 Codex reasoning items · private backup kept',
      '[resume] repaired 1 Codex reasoning items · private backup kept',
    ])
  })

  it('repairs only while the operation holds, and says why a history is left as it is', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { deps, helpers } = setup()
    const codex = session({ engine: 'codex' })
    const current = () => true
    await helpers.prepareSessionResume(codex, current)
    expect(vi.mocked(prepareResume).mock.calls[0]).toEqual([codex, current])
    vi.mocked(prepareResume).mockResolvedValueOnce({ repairedItems: 0, unrepaired: 'too_large' })
    await helpers.prepareSessionResume(codex, held)
    vi.mocked(prepareResume).mockResolvedValueOnce({ repairedItems: 0, unrepaired: 'timed_out' })
    await helpers.prepareSessionResume(codex, held)
    // A host move that stops waiting moves the agent with its history as it is (lib/hostMove/moveAgent.ts).
    vi.mocked(prepareResume).mockResolvedValueOnce({ repairedItems: 0, unrepaired: 'cancelled' })
    expect(await helpers.prepareSessionResume(codex, held)).toBe(false)
    expect(warn.mock.calls.map(([line]) => String(line))).toEqual([
      '[resume] a1 · Codex reasoning items not repaired: its history is over 1 GiB, or a record over 16 MiB · the history is left as it is',
      '[resume] a1 · Codex reasoning items not repaired: the repair took over 60 s · the history is left as it is',
      '[resume] a1 · Codex reasoning items not repaired: what asked for it stopped waiting · the history is left as it is',
    ])
  })

  it("brings a Pi conversation an older grid launch left in the daemon's folder home before it resumes", async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { helpers } = setup()
    const old = '/data/grid-launch-config/c88e/sessions/--w--/s1.jsonl'
    const pi = session({ engine: 'pi', transcriptPath: old })
    vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', '')
    vi.stubEnv('PI_CODING_AGENT_DIR', '')
    vi.mocked(bringPiSessionHome).mockReturnValueOnce('/home/.pi/agent/sessions/--w--/s1.jsonl')
    await helpers.prepareSessionResume(pi, held)
    const [path, roots, sessions] = vi.mocked(bringPiSessionHome).mock.calls[0]!
    expect(path).toBe(old)
    expect(roots.map((root) => root.split('/').at(-1))).toEqual(['grid-engine-config', 'grid-launch-config'])
    expect(sessions).toMatch(/\/agent\/sessions$/)
    // Pi's own variables move where it keeps sessions, as they move where Pi looks for them.
    vi.stubEnv('PI_CODING_AGENT_DIR', '/moved/agent')
    await helpers.prepareSessionResume(pi, held)
    expect(vi.mocked(bringPiSessionHome).mock.calls[1]![2]).toBe('/moved/agent/sessions')
    vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', '/moved/sessions')
    vi.mocked(bringPiSessionHome).mockReturnValueOnce(old)
    await helpers.prepareSessionResume(pi, held)
    expect(vi.mocked(bringPiSessionHome).mock.calls[2]![2]).toBe('/moved/sessions')
    // Said once, for the copy; nothing for a conversation already home, or another engine's.
    await helpers.prepareSessionResume(session({ engine: 'codex' }), held)
    expect(bringPiSessionHome).toHaveBeenCalledTimes(3)
    expect(log.mock.calls.map(([line]) => String(line))).toEqual([
      `[resume] a1 · pi's conversation brought home · ${hashOf('/home/.pi/agent/sessions/--w--/s1.jsonl')}`,
    ])
    // A copy that fails never costs the relaunch: it runs after the old Pi stopped.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(bringPiSessionHome).mockImplementationOnce(() => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }) })
    await expect(helpers.prepareSessionResume(pi, held)).resolves.toBe(false)
    vi.mocked(bringPiSessionHome).mockImplementationOnce(() => { throw 'odd' })
    await expect(helpers.prepareSessionResume(pi, held)).resolves.toBe(false)
    expect(warn.mock.calls.map(([line]) => String(line))).toEqual([
      "[resume] a1 · could not bring pi's conversation home · EACCES",
      "[resume] a1 · could not bring pi's conversation home · string",
    ])
    vi.unstubAllEnvs()
  })
})

describe('a grid launch, as the core asks the models service for it', () => {
  afterEach(() => { vi.clearAllMocks() })
  const grid: GridLaunchOverride = { networkId: 'grid-1', networkName: 'Home grid', baseUrl: 'https://grid.example/v1', apiKey: 'k', model: 'm' }
  const api: GridLaunchOverride = { networkId: 'api:openrouter', networkName: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'k', model: 'q' }
  const request = (override = grid): GridLaunchRequest => ({ engine: 'claude', override, machine: { hermesSystemManaged: false } })

  it("hands back models' answer as it is, including saved API details owned by models", async () => {
    const built: GridLaunchAnswer = { ok: true, launch: { env: {}, args: [], webSearch: 'on' }, override: grid }
    expect(await gridLaunchThrough(() => ({ gridLaunch: async () => built }))(request())).toBe(built)
    const refused: GridLaunchAnswer = { ok: false, error: 'API_UNAVAILABLE', detail: 'OpenRouter was removed.', apiBase: 'https://openrouter.ai/api/v1' }
    expect(await gridLaunchThrough(() => ({ gridLaunch: async () => refused }))(request(api))).toBe(refused)
  })

  it('refuses at once, naming the grid or the API, when models is down or answers nothing usable', async () => {
    const down = gridLaunchThrough(() => ({ gridLaunch: async () => { throw new Error('SERVICE_UNAVAILABLE') } }))
    // `unavailable` names the service, so a restore holds the agent for it rather than failing it.
    expect(await down(request())).toEqual({
      ok: false, error: 'GRID_UNAVAILABLE', unavailable: 'models',
      detail: 'The models service is not running, so claude cannot be put on Home grid. Try again in a moment.',
    })
    expect(await down(request(api))).toMatchObject({ ok: false, error: 'API_UNAVAILABLE', detail: expect.stringContaining('on OpenRouter') })
    // A port that is not there at all (models off) is the same refusal, not a throw out of the launch.
    expect(await gridLaunchThrough(() => { throw new Error('no port') })(request())).toMatchObject({ error: 'GRID_UNAVAILABLE' })
  })
})

describe('a restart asks the engine what the agent runs now (#6038)', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks() })

  it('asks nothing for another engine, one its worker doesn\'t host, a grid row, assignment or launch, or a row with no conversation', async () => {
    const { deps } = setup()
    const helpers = createLaunchHelpers({ ...deps, runningHosted: engine => engine !== 'codex' })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const grid = { networkId: 'grid-1', networkName: 'Home grid' } as RegisteredSession['gridLaunch']
    // A row on grid with no launch record yet is on grid too, as retarget counts it.
    const assigned = { baseUrl: 'http://127.0.0.1:8080/v1', model: 'qwen3' }
    for (const row of [running({ engine: 'opencode' }), running({ engine: 'codex' }), running({ gridLaunch: grid }),
      running({ grid: assigned }), running({ sessionId: '' }), running({ transcriptPath: undefined })]) {
      expect(await helpers.askRunning(row)).toBeNull()
    }
    expect(await helpers.askRunning(running(), { gridLaunchRecord: { override: grid, webSearch: 'on' } } as never)).toBeNull()
    expect(deps.readRunning).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('asks the row\'s session, file and version, and passes a checked answer', async () => {
    const { deps, helpers } = setup()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const max = { args: ['--effort', 'max', '--model', 'claude-opus-4-7'], rule: 'command' as const }
    vi.mocked(deps.readRunning).mockResolvedValueOnce(max)
    expect(await helpers.askRunning(running(), { extraArgs: [] } as unknown as LaunchOverrides)).toEqual(max)
    expect(deps.readRunning).toHaveBeenLastCalledWith('claude', { sessionId: 's1', transcriptPath: '/projects/-work/s1.jsonl', cliVersion: '2.1.357', launchMode: false })
    // A launch on a model setting no reply records: the reader is told, and looks for the pick that ends it.
    vi.mocked(deps.readRunning).mockResolvedValueOnce(max)
    await helpers.askRunning(running(), { extraArgs: ['--model', 'opusplan'] } as unknown as LaunchOverrides)
    expect(deps.readRunning).toHaveBeenLastCalledWith('claude', expect.objectContaining({ launchMode: true }))
    // A level chosen in a turn that no record says: the row's goes along, and only while it is chosen (#6412).
    const shownModel = { selectedModel: 'runtime-v1:a1:claude:opus@high' }
    for (const [row, kept] of [[{ ...shownModel, chosen: { at: 5, over: 'low' } }, { kept: { effort: 'high', at: 5 } }],
      [{ ...shownModel, chosen: { at: Date.now() + 60_000, over: 'low' } }, {}], [shownModel, {}]] as const) {
      vi.mocked(deps.readRunning).mockResolvedValueOnce(max)
      await helpers.askRunning(running({ shownModel: row }))
      expect(vi.mocked(deps.readRunning).mock.lastCall![1]).toEqual({ sessionId: 's1', transcriptPath: '/projects/-work/s1.jsonl', cliVersion: '2.1.357', launchMode: false, ...kept })
    }
    // No version on the row: the worker gates ultracode as for an unknown one.
    vi.mocked(deps.readRunning).mockResolvedValueOnce({ args: ['-m', 'gpt-5.6', '-c', 'model_reasoning_effort="xhigh"'], rule: 'thread' })
    await helpers.askRunning(running({ engine: 'codex', cliVersion: null }))
    expect(deps.readRunning).toHaveBeenLastCalledWith('codex', { sessionId: 's1', transcriptPath: '/projects/-work/s1.jsonl', cliVersion: null, launchMode: false })
    vi.mocked(deps.readRunning).mockResolvedValueOnce({ args: ['-m', 'gpt-5.6'], rule: 'thread' })
    await helpers.askRunning(running({ engine: 'codex', cliVersion: undefined as never }))
    expect(deps.readRunning).toHaveBeenLastCalledWith('codex', expect.objectContaining({ cliVersion: null }))
    // A version with a suffix asks with its leading x.y.z, which the worker's check takes; one with none asks with null.
    vi.mocked(deps.readRunning).mockResolvedValueOnce({ args: ['-m', 'gpt-5.6'], rule: 'thread' })
    await helpers.askRunning(running({ engine: 'codex', cliVersion: '0.181.0-alpha.2' }))
    expect(deps.readRunning).toHaveBeenLastCalledWith('codex', expect.objectContaining({ cliVersion: '0.181.0' }))
    for (const cliVersion of ['codex-cli 0.181.0', '0.181.0123456', '0.181']) {
      vi.mocked(deps.readRunning).mockResolvedValueOnce({ args: ['-m', 'gpt-5.6'], rule: 'thread' })
      await helpers.askRunning(running({ engine: 'codex', cliVersion }))
      expect(deps.readRunning).toHaveBeenLastCalledWith('codex', expect.objectContaining({ cliVersion: null }))
    }
    vi.mocked(deps.readRunning).mockResolvedValueOnce({ args: [], rule: 'auto' })
    expect(await helpers.askRunning(running())).toEqual({ args: [], rule: 'auto' })
    expect(await helpers.askRunning(running())).toBeNull()
    // The rule and the effort word, never the model, the path or the session.
    expect(lines(log)).toEqual([
      '[restart] a1 keeps command · max · N ms',
      '[restart] a1 keeps command · max · N ms',
      '[restart] a1 keeps command · max · N ms',
      '[restart] a1 keeps command · max · N ms',
      '[restart] a1 keeps command · max · N ms',
      '[restart] a1 keeps thread · xhigh · N ms',
      '[restart] a1 keeps thread · - · N ms',
      '[restart] a1 keeps thread · - · N ms',
      '[restart] a1 keeps thread · - · N ms',
      '[restart] a1 keeps thread · - · N ms',
      '[restart] a1 keeps thread · - · N ms',
      '[restart] a1 keeps auto · - · N ms',
      '[restart] a1 keeps nothing · N ms',
    ])
  })

  it('a worker that never answers: nothing, after RESTART_WAIT_MS, one line', async () => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { call, readRunning } = restartReads(async method => await capable(method) ?? new Promise(() => {}))
    const { deps } = setup()
    let answer: unknown = 'pending'
    void createLaunchHelpers({ ...deps, readRunning }).askRunning(running()).then(value => { answer = value })
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS - 1)
    expect(answer).toBe('pending')
    expect(call.mock.calls.map(([, method]) => method)).toEqual([RESTART_CAPABILITIES, RESTART_READ])
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toBeNull()
    expect(log.mock.calls.map(([line]) => String(line))).toEqual([`[restart] a1 keeps nothing · ENGINE_UNAVAILABLE · ${RESTART_WAIT_MS} ms`])
  })

  it('the read tells the worker the time the core has left as it sends it, the worker\'s start spent', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    // The worker's cold start is its capability's answer, 300 ms in.
    const { call, readRunning } = restartReads(async method => method === RESTART_CAPABILITIES
      ? new Promise(resolve => { setTimeout(async () => resolve((await capable(method))!), 300) })
      : { version: RESTART_VERSION, answer: null })
    const { deps } = setup()
    const asked = createLaunchHelpers({ ...deps, readRunning }).askRunning(running())
    await vi.advanceTimersByTimeAsync(300)
    expect(await asked).toBeNull()
    expect(call.mock.calls.map(([, method, payload]) => [method, payload])).toEqual([
      [RESTART_CAPABILITIES, { version: RESTART_VERSION }],
      [RESTART_READ, { version: RESTART_VERSION, sessionId: 's1', transcriptPath: '/projects/-work/s1.jsonl', cliVersion: '2.1.357', launchMode: false, waitMs: RESTART_WAIT_MS - 300 }],
    ])
  })

  it('an older worker that doesn\'t know the read: nothing', async () => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    // A worker has no answer for a request it doesn't know, so its link answers at its wait as for one that is gone.
    const { call, readRunning } = restartReads(() => new Promise(resolve => { setTimeout(() => resolve({ error: 'SERVICE_UNAVAILABLE' }), RESTART_WAIT_MS - 10) }))
    const { deps } = setup()
    const asked = createLaunchHelpers({ ...deps, readRunning }).askRunning(running())
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(await asked).toBeNull()
    expect(call.mock.calls.map(([, method]) => method)).toEqual([RESTART_CAPABILITIES])
    expect(lines(log)).toEqual(['[restart] a1 keeps nothing · ENGINE_UNAVAILABLE · N ms'])
  })

  it('a refused answer is nothing, and the line names it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const refused = { args: ['--dangerously-skip-permissions', 'x'], rule: 'command' }
    const { readRunning } = restartReads(async method => await capable(method) ?? { version: RESTART_VERSION, answer: refused })
    const { deps } = setup()
    expect(await createLaunchHelpers({ ...deps, readRunning }).askRunning(running())).toBeNull()
    // The core's own check holds whatever reads for it, as does a read that fails in any other way.
    const helpers = createLaunchHelpers(deps)
    vi.mocked(deps.readRunning).mockResolvedValueOnce(refused)
    expect(await helpers.askRunning(running())).toBeNull()
    vi.mocked(deps.readRunning).mockRejectedValueOnce(new EngineReadError('ENGINE_BUSY'))
    expect(await helpers.askRunning(running())).toBeNull()
    vi.mocked(deps.readRunning).mockRejectedValueOnce(new TypeError('odd'))
    expect(await helpers.askRunning(running())).toBeNull()
    expect(lines(log)).toEqual([
      '[restart] a1 keeps nothing · ENGINE_INVALID_REPLY · N ms',
      '[restart] a1 keeps nothing · ENGINE_INVALID_REPLY · N ms',
      '[restart] a1 keeps nothing · ENGINE_BUSY · N ms',
      '[restart] a1 keeps nothing · TypeError · N ms',
    ])
  })

  const built = (): LaunchOverrides => ({ env: { A: '1' }, clearEnv: [], extraArgs: ['--model', 'opus', '--effort', 'high', '--chrome'], ownerArgs: ['--model', 'haiku'] })

  it('relaunchStopped puts the answer\'s words in place of the launch model\'s, and the owner\'s words stay apart', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, helpers } = setup()
    const row = running()
    vi.mocked(buildLaunchOverrides).mockResolvedValueOnce({ ok: true, overrides: built() }).mockResolvedValueOnce({ ok: true, overrides: built() })
    vi.mocked(deps.readRunning).mockResolvedValueOnce({ args: ['--effort', 'max'], rule: 'command' })
    expect(await helpers.relaunchStopped(row, row, held)).toEqual({ ok: true, overrides: { ...built(), extraArgs: ['--chrome', '--effort', 'max'] } })
    expect(deps.readRunning).toHaveBeenCalledWith('claude', { sessionId: 's1', transcriptPath: '/projects/-work/s1.jsonl', cliVersion: '2.1.357', launchMode: false })
    // The file decided, with no level to pass: the launch model's words go all the same.
    vi.mocked(deps.readRunning).mockResolvedValueOnce({ args: [], rule: 'auto' })
    expect(await helpers.relaunchStopped(row, row, held)).toMatchObject({ ok: true, overrides: { extraArgs: ['--chrome'], ownerArgs: ['--model', 'haiku'] } })
  })

  it('relaunchStopped with no answer gives the overrides as built', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, helpers } = setup()
    const row = running()
    vi.mocked(buildLaunchOverrides).mockResolvedValueOnce({ ok: true, overrides: built() })
    expect(await helpers.relaunchStopped(row, row, held)).toEqual({ ok: true, overrides: built() })
    expect(deps.readRunning).toHaveBeenCalledTimes(1)
    // A launch that could not be built is answered as it is, and asks nothing.
    const refused = { ok: false as const, error: 'API_UNAVAILABLE', detail: 'gone' }
    vi.mocked(buildLaunchOverrides).mockResolvedValueOnce(refused)
    expect(await helpers.relaunchStopped(row, row, held)).toEqual(refused)
    expect(deps.readRunning).toHaveBeenCalledTimes(1)
  })

  it('relaunchStopped asks nothing once the resume stops being current', async () => {
    const { deps, helpers } = setup()
    const row = running()
    let current = true
    vi.mocked(buildLaunchOverrides).mockImplementationOnce(async () => { current = false; return { ok: true, overrides: built() } })
    expect(await helpers.relaunchStopped(row, row, () => current)).toMatchObject({ ok: false, error: 'AGENT_CHANGED' })
    // Or as the last of its preparation runs, once the build itself has looked.
    current = true
    vi.mocked(buildLaunchOverrides).mockResolvedValueOnce({ ok: true, overrides: built() })
    vi.mocked(deps.prepareApiTools).mockImplementationOnce(() => { current = false })
    expect(await helpers.relaunchStopped(row, row, () => current)).toMatchObject({ ok: false, error: 'AGENT_CHANGED' })
    expect(deps.readRunning).not.toHaveBeenCalled()
  })
})
