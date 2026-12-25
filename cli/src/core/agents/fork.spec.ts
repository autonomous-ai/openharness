import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installedDsh } from '../../dsh/installed.js'
import { createAndRegisterPane } from '../../lib/createAgentPane.js'
import { WindowsBatchLaunchRefused } from '../../lib/windows/launch.js'
import { enginePathOverride } from '../../lib/engineBin.js'
import { isWindowsHeldPane, windowsAfterExit } from '../../lib/windows/engineStart.js'
import { buildEngineLaunchArgv, engineLaunchEnv, launchAttempts, refusePermissionFlagIfUnsupported, supportsNamedAgent } from '../../lib/engineLaunch.js'
import { planFork } from '../../lib/forkAgent.js'
import { prepareInstructionWrites } from '../../scm/launch.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { createAgentForker, type ForkAgentDeps } from './fork.js'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { createLaunchHelpers } from './launch.js'
import { createRestoreLaunch } from './restoreLaunch.js'
import { GUEST_HARNESS_REFUSAL } from '../guestPolicy.js'
import { missingHookScript } from '../../engines/kit/notifyHooks.js'
import { FOLDER_NOT_ANSWERING, folderNotAnswering } from '../../lib/workspaceCheck.js'

// Real native preparation asks the fixture engine for its help: answered in this process (testing/engineHelpInProcess.ts).
vi.mock('node:child_process', async (real) => (await import('../../testing/engineHelpInProcess.js')).withEngineHelp(await real<typeof import('node:child_process')>()))
vi.mock('../../dsh/installed.js', () => ({ installedDsh: vi.fn(() => undefined) }))
vi.mock('../../lib/workspaceCheck.js', async real => {
  const actual = await real<typeof import('../../lib/workspaceCheck.js')>()
  return { ...actual, folderNotAnswering: vi.fn(actual.folderNotAnswering) }
})

// OpenCode's version probe is its own code, loaded for an OpenCode launch alone; a test may say it could not be.
vi.mock('../../engines/inProcess.js', async (real) => {
  const actual = await real<typeof import('../../engines/inProcess.js')>()
  return { ...actual, loadEngine: vi.fn(actual.loadEngine) }
})
vi.mock('../../engines/launchControl.js', () => ({ opencodeMajorVersion: vi.fn(() => 2) }))
vi.mock('../../lib/createAgentPane.js', () => ({ createAndRegisterPane: vi.fn() }))
vi.mock('../../lib/engineBin.js', async (real) => ({ ...await real<object>(), enginePathOverride: vi.fn(() => null) }))
vi.mock('../../lib/engineInstall.js', async (real) => ({ ...await real<object>(), engineInstallRecipe: vi.fn(() => ({ install: 'recipe' })) }))
vi.mock('../../lib/engineLaunch.js', async (real) => ({
  ...await real<object>(),
  buildEngineCommandArgv: vi.fn(() => ['claude']),
  buildEngineLaunchArgv: vi.fn(() => ['zsh', '-lc', 'claude']),
  engineLaunchEnv: vi.fn(() => undefined),
  launchAttempts: vi.fn((first: string[]) => () => first),
  namedAgentArgs: vi.fn((_engine: string, agent: string) => ['--agent', agent]),
  refusePermissionFlagIfUnsupported: vi.fn(async () => null),
  supportsNamedAgent: vi.fn(() => true),
}))
vi.mock('../../scm/launch.js', async (real) => {
  const actual = await real<typeof import('../../scm/launch.js')>()
  return { ...actual, prepareInstructionWrites: vi.fn(actual.prepareInstructionWrites) }
})
vi.mock('../../engines/kit/notifyHooks.js', async (real) => ({ ...await real<object>(), missingHookScript: vi.fn(() => null) }))
vi.mock('../../lib/forkAgent.js', async (real) => ({ ...await real<object>(), planFork: vi.fn(() => ({ ok: true, level: 'native', forkSessionId: 's1' })) }))

const launchDsh = vi.fn<ForkAgentDeps['dshLaunch']['launch']>(async () => ({ ok: true, launch: { env: { HARNESS_DSH: 'blender' }, args: ['--dsh'] } }))

const root = mkdtempSync(join(tmpdir(), 'core-fork-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const work = join(root, 'work')
mkdirSync(work)
writeFileSync(join(root, 'file'), '')

const source = (over: Partial<RegisteredSession> = {}): RegisteredSession =>
  ({ agentId: 'a1', sessionId: 's1', engine: 'claude', cwd: work, name: 'Builder', transcriptPath: '/t/s1.jsonl', ...over }) as RegisteredSession
const pending = { agentId: 'f1', sessionId: '', engine: 'claude' } as RegisteredSession

function setup(row: RegisteredSession | null = source(), over: Partial<ForkAgentDeps> = {}) {
  const runFirst = vi.fn(async (_kind: 'create' | 'fork', _prompt: string | null, launch: (id?: string) => Promise<unknown>) =>
    launch('private-0123456789abcdef'))
  const deps: ForkAgentDeps = {
    createBackend: {} as ForkAgentDeps['createBackend'],
    registry: { byAgent: vi.fn(() => row ?? undefined) } as unknown as ForkAgentDeps['registry'],
    mirror: {
      isBusy: vi.fn(() => false),
      recentAsks: vi.fn(() => ['build it']),
      recent: vi.fn(() => [{ recap: 'built', text: 'Built the app.' }, { recap: '', text: 'Ran the tests.' }]),
      lastFullText: vi.fn(() => 'All green.'),
    } as unknown as ForkAgentDeps['mirror'],
    pendingForkInherit: new Map(),
    watchNewPane: vi.fn(async () => {}),
    announceSession: vi.fn(),
    attach: vi.fn(),
    prepareApiTools: vi.fn(),
    // What a restart or a resume relaunches the row with (launch.ts): a Codex profile's CODEX_HOME here.
    relaunchOverrides: vi.fn(async (session: RegisteredSession) => ({
      ok: true as const, overrides: { env: (session.codexHome ? { CODEX_HOME: session.codexHome } : {}) as Record<string, string>, extraArgs: [] as string[], clearEnv: [] as string[] },
    })),
    gridName: () => 'grid-me',
    dshLaunch: { launch: launchDsh },
    ...over,
  }
  return { deps, runFirst, fork: createAgentForker(Object.assign(deps, { receipts: { runFirst } })) }
}

describe('forking an agent', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(createAndRegisterPane).mockReset().mockResolvedValue({ ok: true, spawned: { runtime: { paneId: '%3' } }, pending } as never)
  })
  // A launch or an installed harness one test queued and never used answers no other test.
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); launchDsh.mockReset(); vi.mocked(installedDsh).mockReset(); vi.mocked(folderNotAnswering).mockReset() })

  it.each(['initial', 'source', 'inspect', 'harness', 'overrides', 'hooks', 'permission', 'instructions'] as const)(
    'cannot dispatch a fork whose original owner is revoked during %s', async stage => {
      let current = stage !== 'initial'
      const revoke = (at: string) => { if (stage === at) current = false }
      const launch = { current: () => true, environment: { HOME: root }, opencodeMajor: 1 } as unknown as NativeLaunch
      vi.mocked(installedDsh).mockReturnValue({ manifest: { name: 'Fixture' } } as never)
      vi.mocked(refusePermissionFlagIfUnsupported).mockImplementation(async () => { revoke('permission'); return null })
      vi.mocked(prepareInstructionWrites).mockImplementation(async () => revoke('instructions'))
      const run = setup(source({ dsh: 'fixture/tools' }), {
        authority: () => () => stage !== 'source',
        native: async (_engine, _source, authority) => { authority.hold({ service: 'native', detail: 'Checking fixture' }); revoke('inspect'); return { ok: true, launch } },
        dshLaunch: { launch: async () => { revoke('harness'); return { ok: true, launch: { env: {}, args: [] } } } },
        relaunchOverrides: async () => { revoke('overrides'); return { ok: true, overrides: { native: launch, env: {}, extraArgs: [], clearEnv: [] } } },
        prepareNative: async () => { revoke('hooks'); return true },
      })
      try {
        const result = await run.fork.prepare({ agentId: 'a1', name: null, prompt: 'original prompt' },
          { id: 'fixture', label: 'harness-claude-fixture', current: () => current, hold: vi.fn() })
        expect(result).toMatchObject({ ok: false, error: 'AGENT_CHANGED' })
        expect(createAndRegisterPane).not.toHaveBeenCalled()
      } finally {
        vi.mocked(installedDsh).mockReset().mockReturnValue(undefined)
        vi.mocked(refusePermissionFlagIfUnsupported).mockReset().mockResolvedValue(null)
        vi.mocked(prepareInstructionWrites).mockReset().mockResolvedValue(undefined)
      }
    },
  )

  it('holds an unconfirmed final fork configuration before permission checks or dispatch', async () => {
    const launch = { current: () => true, environment: { HOME: root }, opencodeMajor: 1 } as unknown as NativeLaunch
    const run = setup(source(), {
      native: async (_engine, _source, authority) => { authority.hold({ service: 'native', detail: 'Checking fixture' }); return { ok: true, launch } },
      relaunchOverrides: async () => ({ ok: true, overrides: { native: launch, env: {}, extraArgs: [], clearEnv: [] } }),
      prepareNative: async () => false,
    })
    expect(await run.fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ unavailable: 'native' })
    expect(refusePermissionFlagIfUnsupported).not.toHaveBeenCalled()
    expect(createAndRegisterPane).not.toHaveBeenCalled()
  })

  // Review of #3954: a fork held by a missing notify.mjs said "Waiting to confirm…", which waiting never changes.
  it('names a missing notify.mjs, and what to do, where a held fork says why', async () => {
    vi.mocked(missingHookScript).mockReturnValue('/opt/harness/hook/notify.mjs')
    try {
      const launch = { current: () => true, environment: { HOME: root }, opencodeMajor: 1 } as unknown as NativeLaunch
      const run = setup(source(), {
        native: async () => ({ ok: true, launch }),
        relaunchOverrides: async () => ({ ok: true, overrides: { native: launch, env: {}, extraArgs: [], clearEnv: [] } }),
        prepareNative: async () => false,
      })
      expect(await run.fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native',
        detail: 'Harness’s hook script is missing (/opt/harness/hook/notify.mjs). Reinstall Harness, then start the agent again.' })
      expect(missingHookScript).toHaveBeenLastCalledWith('claude')
      expect(createAndRegisterPane).not.toHaveBeenCalled()
    } finally { vi.mocked(missingHookScript).mockReturnValue(null) }
  })

  it('holds unavailable native preparation without touching the source or opening a pane', async () => {
    const native = vi.fn(async () => ({ ok: false as const, error: 'NATIVE_LAUNCH_HELD' as const, unavailable: 'native' as const, detail: 'Installing' }))
    const run = setup(source(), { native })
    expect(await run.fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ unavailable: 'native' })
    expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
    expect(createAndRegisterPane).not.toHaveBeenCalled()
  })

  it('prepares final fork locations with one snapshot and retains ownership until dispatch', async () => {
    vi.mocked(installedDsh).mockReturnValueOnce({ manifest: { name: 'Fixture' } } as never)
    const launch = { current: () => true, opencodeMajor: 2, environment: { HOME: '/fixture/home', CODEX_HOME: '/fixture/profile' }, token: 'fixture-native' } as unknown as NativeLaunch
    const native = vi.fn(async () => ({ ok: true as const, launch }))
    const prepareNative = vi.fn(async () => true)
    const relaunchOverrides = vi.fn(async () => ({ ok: true as const, overrides: { native: launch, env: { CODEX_HOME: '/fixture/profile' }, extraArgs: [], clearEnv: [] } }))
    const run = setup(source({ engine: 'codex', dsh: 'fixture/tools' }), { native, prepareNative, relaunchOverrides })
    let current = true
    const authority = { id: 'fixture-operation', label: 'harness-codex-fixture', current: () => current, hold: vi.fn() }
    const prepared = await run.fork.prepare({ agentId: 'a1', name: null, prompt: null }, authority)
    expect(prepared.ok).toBe(true)
    expect(native).toHaveBeenCalledOnce()
    expect(relaunchOverrides).toHaveBeenCalledWith(expect.any(Object), expect.any(Object), expect.any(Function), launch, authority.label)
    expect(prepareNative).toHaveBeenCalledWith(launch, expect.any(Function), expect.objectContaining({ CODEX_HOME: '/fixture/profile', HARNESS_DSH: 'blender' }), expect.any(Array))
    expect(createAndRegisterPane).not.toHaveBeenCalled()
    current = false
    if (!prepared.ok) throw Error('fixture held')
    expect(await prepared.dispatch()).toMatchObject({ error: 'AGENT_CHANGED' })
    expect(createAndRegisterPane).not.toHaveBeenCalled()
  })

  it.each(['claude', 'codex'] as const)('keeps real %s launch preparation authorized and records its final harness-selected home', async engine => {
    const executable = await import('../../engines/kit/launchExecutable.js')
    // An engine that runs (the child_process mock above): a launch that names no mode still asks for its help.
    vi.spyOn(executable, 'captureLaunchExecutable').mockResolvedValue({ state: 'ready',
      executable: { command: '/fixture/engine', identity: 'fixture', current: () => true },
      environment: { HOME: root, PATH: '/fixture/bin' },
    })
    const { inspectNativeLaunch } = await import('../../engines/nativeLaunch.js')
    const prepareNative = (native: NativeLaunch, current: () => boolean, environment?: Readonly<Record<string, string>>, clear?: readonly string[]) => native.prepareHooks(0, current, environment, clear)
    const helpers = createLaunchHelpers({ authority: () => () => true, prepareApiTools: vi.fn(), setGridLaunch: vi.fn(), prepareResume: async () => ({ repairedItems: 0 }), readRunning: async () => null, runningHosted: () => false,
      launchOverridesDeps: { native: (engine, source) => inspectNativeLaunch(engine, source), prepareNative,
        machine: () => ({ hermesSystemManaged: false }), gridLaunch: vi.fn(), writeGridConfigDir: vi.fn(),
        capabilities: async () => ({ sessionEnv: true }), installCodexHooks: async () => true,
      },
    })
    const finalHome = join(root, 'harness-codex')
    vi.mocked(installedDsh).mockReturnValueOnce({ manifest: { name: 'Fixture' } } as never)
    launchDsh.mockResolvedValueOnce({ ok: true, launch: { env: { CODEX_HOME: finalHome }, args: [] } })
    const run = setup(source({ engine, codexHome: join(root, 'selected-codex'), dsh: 'fixture/tools' }), { native: (engine, source) => inspectNativeLaunch(engine, source), prepareNative, relaunchOverrides: helpers.relaunchOverrides })
    const forked = await run.fork({ agentId: 'a1', name: null, prompt: null })
    expect(forked, JSON.stringify(forked)).toMatchObject({ ok: true })
    expect(executable.captureLaunchExecutable).toHaveBeenCalledOnce()
    const request = vi.mocked(createAndRegisterPane).mock.calls[0]![0]
    expect(request.current?.()).toBe(true)
    expect(request.env?.HOME).toBe(root)
    expect(request.env?.CODEX_HOME).toBe(finalHome)
    if (engine === 'codex') expect(request.codexHome).toBe(finalHome)
  })

  it('builds a retry pane\'s launch again with the same options, as the first pane\'s shell removed its one-time file', async () => {
    expect(await setup().fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ ok: true })
    expect(vi.mocked(createAndRegisterPane).mock.calls[0]![0].argv).toBe(vi.mocked(launchAttempts).mock.results.at(-1)!.value)
    const [first, build] = vi.mocked(launchAttempts).mock.calls.at(-1)!
    const built = vi.mocked(buildEngineLaunchArgv).mock.results.length
    expect(first).toBe(vi.mocked(buildEngineLaunchArgv).mock.results[built - 1]!.value)
    expect(build()).toBe(vi.mocked(buildEngineLaunchArgv).mock.results[built]!.value)
    expect(vi.mocked(buildEngineLaunchArgv).mock.calls[built]).toEqual(vi.mocked(buildEngineLaunchArgv).mock.calls[built - 1])
  })

  it('keeps its source\'s Claude account on its row', async () => {
    expect(await setup(source({ claudeHome: '/profiles/work' })).fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ ok: true })
    expect(vi.mocked(createAndRegisterPane).mock.calls[0]![0].claudeHome).toBe('/profiles/work')
  })

  // A fork launches with its source's flags (relaunchOverrides): its row records them, so its effort is read as launched
  // and a restart of the fork launches with them again (review of #4090).
  it('records the model and effort its source was launched with on the fork\'s row', async () => {
    expect(await setup(source({ launchModel: { model: 'opus', effort: 'xhigh' } })).fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ ok: true })
    expect(vi.mocked(createAndRegisterPane).mock.calls[0]![0].launchModel).toEqual({ model: 'opus', effort: 'xhigh' })
    vi.mocked(createAndRegisterPane).mockClear()
    expect(await setup(source()).fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ ok: true })
    expect(vi.mocked(createAndRegisterPane).mock.calls[0]![0]).not.toHaveProperty('launchModel')
  })

  // The receipt a launch the native guard holds is recovered from (registry.ts `creationId`).
  it('records the fork receipt\'s id on the fork\'s row', async () => {
    const prepared = await setup().fork.prepare({ agentId: 'a1', name: null, prompt: null, creationId: 'fork-0123456789abcdef' },
      { id: 'harness-claude-fixture', label: 'harness-claude-fixture', current: () => true, hold: vi.fn() })
    expect(prepared.ok && await prepared.dispatch()).toMatchObject({ ok: true })
    expect(vi.mocked(createAndRegisterPane).mock.calls[0]![0].creationId).toBe('fork-0123456789abcdef')
  })

  // As a create's (create.spec.ts): refused once its receipt was claimed, a fork never started (#6146).
  it.each([
    ['its guard to hold it', 'darwin', {}, true],
    ['a held pane on Windows', 'win32', {}, true],
    ['no receipt to start it again from', 'darwin', { creationId: undefined }, false],
    ['no session to fork again', 'darwin', { sessionId: '' }, false],
    ['no executable for a guard to compare', 'darwin', { executable: null }, false],
    ['its source changed', 'darwin', { gone: true }, false],
  ] as const)('a fork whose files changed as it is dispatched, with %s', async (_what, os, over, opens) => {
    const { creationId, sessionId, executable, gone } = { creationId: 'fork-0123456789abcdef', sessionId: 's1', executable: {}, gone: false, ...over }
    let changed = false
    const native = { token: 'tok-1', executable, proofs: [], environment: { HOME: root }, opencodeMajor: 1, current: () => !changed } as unknown as NativeLaunch
    const run = setup(source({ sessionId }), { native: async () => ({ ok: true, launch: native }), authority: () => () => !(changed && gone),
      relaunchOverrides: async () => ({ ok: true, overrides: { native, env: {}, extraArgs: [], clearEnv: [] } }) })
    const prepared = await run.fork.prepare({ agentId: 'a1', name: null, prompt: null, creationId },
      { id: 'harness-claude-fixture', label: 'harness-claude-fixture', current: () => true, hold: vi.fn() })
    changed = true
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    try {
      vi.mocked(buildEngineLaunchArgv).mockImplementation(() => { throw new WindowsBatchLaunchRefused('claude', 'C:\\tools\\claude.cmd') })
      Object.defineProperty(process, 'platform', { ...platform, value: os })
      expect(prepared.ok && await prepared.dispatch()).toMatchObject(opens ? { ok: true } : { ok: false, error: 'AGENT_CHANGED' })
    } finally { Object.defineProperty(process, 'platform', platform); vi.mocked(buildEngineLaunchArgv).mockReset().mockReturnValue(['zsh', '-lc', 'claude']) }
    const panes = vi.mocked(createAndRegisterPane).mock.calls.map(([pane]) => pane)
    expect(panes).toHaveLength(opens ? 1 : 0)
    for (const pane of panes) {
      expect(pane).toMatchObject({ creationId, nativeToken: 'tok-1', forkedFrom: { agentId: 'a1', sessionId: 's1', transcriptPath: '/t/s1.jsonl' } })
      expect(pane.current?.()).toBe(true)
      if (os === 'win32') expect([isWindowsHeldPane(pane.argv(1)), pane.argv(1).at(-1), pane.paneLaunch?.afterExit]).toEqual([true, 'tok-1', undefined])
    }
  })

  it.each(['darwin', 'win32'])('a bare launch names its recovery receipt when a fork is held on %s', async os => {
    let changed = false
    const native = { token: 'tok-1', executable: {}, proofs: [], environment: { HOME: root }, opencodeMajor: 1, current: () => !changed } as unknown as NativeLaunch
    const { fork, runFirst } = setup(source(), {
      native: async () => ({ ok: true, launch: native }),
      relaunchOverrides: async () => ({ ok: true, overrides: { native, env: {}, extraArgs: [], clearEnv: [] } }),
      prepareApiTools: () => { changed = true },
    })
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: os })
      expect(await fork({ agentId: 'a1', name: null, prompt: 'try again' })).toEqual({ ok: true, session: pending, level: 'native' })
    } finally { Object.defineProperty(process, 'platform', platform) }
    expect(runFirst).toHaveBeenCalledTimes(1)
    expect(runFirst).toHaveBeenCalledWith('fork', 'try again', expect.any(Function))
    const [pane] = vi.mocked(createAndRegisterPane).mock.calls[0]
    expect(pane).toMatchObject({ creationId: 'private-0123456789abcdef', nativeToken: 'tok-1', forkedFrom: { agentId: 'a1', sessionId: 's1' } })
    expect(pane.sessionLabel).not.toBe(pane.creationId)
    expect(pane.current?.()).toBe(true)
    expect(isWindowsHeldPane(pane.argv(1))).toBe(os === 'win32')
  })

  it('uses a caller receipt directly without reserving another', async () => {
    const { fork, runFirst } = setup()
    const creationId = 'fork-0123456789abcdef'
    expect(await fork({ agentId: 'a1', name: null, prompt: null, creationId })).toEqual({ ok: true, session: pending, level: 'native' })
    expect(runFirst).not.toHaveBeenCalled()
    expect(vi.mocked(createAndRegisterPane).mock.calls[0][0].creationId).toBe(creationId)
  })

  it('does not take the authority label as a receipt when preparing a fork', async () => {
    const { fork, runFirst } = setup()
    const prepared = await fork.prepare({ agentId: 'a1', name: null, prompt: null },
      { id: 'receipt-like-authority-id', label: 'harness-claude-fixture', current: () => true, hold: vi.fn() })
    expect(prepared.ok && await prepared.dispatch()).toMatchObject({ ok: true })
    expect(runFirst).not.toHaveBeenCalled()
    expect(vi.mocked(createAndRegisterPane).mock.calls[0][0]).not.toHaveProperty('creationId')
  })

  it('cannot rebuild a held handoff from the original prompt alone', async () => {
    const realPlan = await vi.importActual<typeof import('../../lib/forkAgent.js')>('../../lib/forkAgent.js')
    vi.mocked(planFork).mockImplementationOnce(realPlan.planFork)
    const { fork, runFirst } = setup(source({ engine: 'opencode' }))
    expect(await fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ ok: true, level: 'handoff' })
    expect(runFirst).toHaveBeenCalledWith('fork', null, expect.any(Function))
    const [pane] = vi.mocked(createAndRegisterPane).mock.calls[0]
    const row = { ...pending, engine: pane.engine, cwd: pane.cwd, creationId: pane.creationId, forkedFrom: pane.forkedFrom,
      launch: { state: 'held', service: 'native', nativeToken: 'tok-1', startsAgain: true, detail: 'Starting again.' } } as RegisteredSession
    const firstLaunchTask = vi.fn(() => ({ task: null }))
    const restore = createRestoreLaunch({
      checkFolder: async () => 'folder', receipts: { firstLaunchTask },
      relaunchOverrides: vi.fn(), downgradedPermission: vi.fn(), prepareSessionResume: vi.fn(),
      askRunning: vi.fn(), refreshGridWebSearch: vi.fn(), launch: vi.fn(),
    })
    expect(await restore(row, { current: () => true })).toMatchObject({ error: 'ENGINE_DID_NOT_START' })
    expect(firstLaunchTask).not.toHaveBeenCalled()
  })

  it('does not open instruction files or install API notes while its harness waits for the Store', async () => {
    vi.mocked(installedDsh).mockReturnValueOnce({ manifest: { name: 'Fixture' } } as never)
    launchDsh.mockResolvedValueOnce({ ok: false, error: 'DSH_UNAVAILABLE', detail: 'Waiting for the Store.', unavailable: 'store' })
    const { fork, deps } = setup(source({ dsh: 'fixture/tools' }))
    expect(await fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ ok: false, error: 'DSH_UNAVAILABLE' })
    expect(prepareInstructionWrites).not.toHaveBeenCalled()
    expect(deps.prepareApiTools).not.toHaveBeenCalled()
    expect(createAndRegisterPane).not.toHaveBeenCalled()
  })

  it('sends the launch\'s Windows variables (no /usr/bin/env there) with the pane env', async () => {
    vi.mocked(engineLaunchEnv).mockReturnValueOnce({ HARNESS_NATIVE_FIXTURE: 'token' })
    expect(await setup(source()).fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ ok: true })
    expect(vi.mocked(createAndRegisterPane).mock.calls[0]![0].env).toMatchObject({ HARNESS_NATIVE_FIXTURE: 'token' })
  })

  it('starts a Windows fork in the source\'s folder, its pane becoming the person\'s shell after it', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      expect(await setup(source()).fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ ok: true })
    } finally { Object.defineProperty(process, 'platform', platform) }
    const cleared = (vi.mocked(buildEngineLaunchArgv).mock.calls.at(-1)![1] as { clearEnv?: string[] }).clearEnv ?? []
    expect(vi.mocked(createAndRegisterPane).mock.calls[0]![0].paneLaunch).toMatchObject({ cwd: work, afterExit: windowsAfterExit('claude'),
      ...(cleared.length ? { clearInherited: cleared } : {}), env: { GRID_NO_UPDATE_CHECK: '1' } })
  })

  it('refuses a batch-file engine on Windows whose first message cmd.exe would read, by name', async () => {
    vi.mocked(buildEngineLaunchArgv).mockImplementationOnce(() => { throw new WindowsBatchLaunchRefused('claude', 'C:\\tools\\claude.cmd') })
    expect(await setup(source()).fork({ agentId: 'a1', name: null, prompt: 'a & b' })).toMatchObject({ ok: false, error: 'ENGINE_LAUNCH_REFUSED', detail: expect.stringContaining('claude.cmd') })
    expect(createAndRegisterPane).not.toHaveBeenCalled()
    vi.mocked(buildEngineLaunchArgv).mockImplementationOnce(() => { throw new Error('fixture') })
    await expect(setup(source()).fork({ agentId: 'a1', name: null, prompt: null })).rejects.toThrow('fixture')
  })

  it('a source folder whose computer does not answer is refused before the fork is planned', async () => {
    const dead = join(root, 'dead')
    vi.mocked(folderNotAnswering).mockImplementation(async path => path === dead
      ? { ok: false, error: 'CWD_NOT_FOUND', detail: FOLDER_NOT_ANSWERING } : null)
    vi.mocked(installedDsh).mockReturnValue({ manifest: { name: 'Fixture' } } as never)
    expect(await setup(source({ cwd: dead, dsh: 'fixture/tools' })).fork({ agentId: 'a1', name: null, prompt: null }))
      .toEqual({ ok: false, error: 'CWD_NOT_FOUND', detail: FOLDER_NOT_ANSWERING })
    expect(planFork).not.toHaveBeenCalled()
    expect(launchDsh).not.toHaveBeenCalled()
    expect(createAndRegisterPane).not.toHaveBeenCalled()
  })

  it('the source changed while its folder was asked', async () => {
    let owns = true
    vi.mocked(folderNotAnswering).mockImplementation(async path => { if (path === work) owns = false; return null })
    expect(await setup(source(), { authority: () => () => owns }).fork({ agentId: 'a1', name: null, prompt: null }))
      .toMatchObject({ ok: false, error: 'AGENT_CHANGED' })
    expect(planFork).not.toHaveBeenCalled()
    expect(createAndRegisterPane).not.toHaveBeenCalled()
  })

  it('refuses without tmux, an agent, a folder, or with a grid or a turn in progress', async () => {
    expect(await setup(source(), { createBackend: null }).fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'TMUX_UNAVAILABLE' })
    expect(await setup(source(), { createBackend: null, noBackendCode: 'PTY_HOST_UNAVAILABLE' }).fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'PTY_HOST_UNAVAILABLE' })
    const missing = setup(null)
    expect(await missing.fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'AGENT_NOT_FOUND' })
    expect(missing.runFirst).not.toHaveBeenCalled()
    // A guest's harness: a fork would start as the owner, with the guest's conversation.
    const guest = setup(source({ guest: 'kim@acme.io' }))
    expect(await guest.fork({ agentId: 'a1', name: null, prompt: null })).toEqual(GUEST_HARNESS_REFUSAL)
    expect(guest.runFirst).not.toHaveBeenCalled()
    expect(await setup(source({ cwd: undefined })).fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ error: 'CWD_NOT_FOUND', detail: expect.stringContaining('no working folder') })
    expect(await setup(source({ cwd: join(root, 'file') })).fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'CWD_NOT_FOUND' })
    expect(await setup(source({ cwd: join(root, 'gone') })).fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'CWD_NOT_FOUND' })
    expect(await setup(source({ grid: { baseUrl: 'g', model: null } } as Partial<RegisteredSession>)).fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ error: 'FORK_ON_GRID_UNSUPPORTED' })
    expect(await setup(source({ gridLaunch: { networkId: 'g' } } as Partial<RegisteredSession>)).fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ error: 'FORK_ON_GRID_UNSUPPORTED' })
    const busy = setup()
    vi.mocked(busy.deps.mirror.isBusy).mockReturnValue(true)
    expect(await busy.fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ error: 'AGENT_BUSY' })
    expect(createAndRegisterPane).not.toHaveBeenCalled()
  })

  it('a local run is not forked', async () => {
    const native = vi.fn()
    const { deps, fork } = setup(source({ engine: 'openclaw', openclawLocal: work }), { native })
    expect(await fork.prepare({ agentId: 'a1', name: null, prompt: null }, { id: 'fixture', label: 'harness-openclaw-fixture', current: () => true, hold: vi.fn() }))
      .toEqual({ ok: false, error: 'FORK_UNSUPPORTED', detail: 'This run cannot be forked.' })
    expect(native).not.toHaveBeenCalled()
    expect(deps.relaunchOverrides).not.toHaveBeenCalled()
    expect(createAndRegisterPane).not.toHaveBeenCalled()
  })

  it('refuses what the plan refuses, a harness no longer installed, a launch it refuses, and a pane it cannot make', async () => {
    vi.mocked(planFork).mockReturnValueOnce({ ok: false, error: 'FORK_UNSUPPORTED', detail: 'amp cannot fork' } as never)
    expect(await setup().fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'FORK_UNSUPPORTED', detail: 'amp cannot fork' })
    expect(await setup(source({ dsh: 'blender' } as Partial<RegisteredSession>)).fork({ agentId: 'a1', name: null, prompt: null })).toMatchObject({ error: 'INVALID_DSH' })
    vi.mocked(installedDsh).mockReturnValue({ manifest: { name: 'Blender' } } as never)
    launchDsh.mockResolvedValueOnce({ ok: false, error: 'DSH_RUNTIME', detail: 'no runtime', thrown: 'Error: no runtime' })
    expect(await setup(source({ dsh: 'blender' } as Partial<RegisteredSession>)).fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'DSH_RUNTIME', detail: 'no runtime' })
    launchDsh.mockResolvedValueOnce({ ok: false, error: 'DSH_UNAVAILABLE', detail: 'Store unavailable', unavailable: 'store' })
    expect(await setup(source({ dsh: 'blender' } as Partial<RegisteredSession>)).fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'DSH_UNAVAILABLE', detail: 'Store unavailable', unavailable: 'store' })
    expect(createAndRegisterPane).not.toHaveBeenCalled()
    vi.mocked(installedDsh).mockReset().mockReturnValue(undefined)
    vi.mocked(refusePermissionFlagIfUnsupported).mockResolvedValueOnce({ error: 'PERMISSION_MODE_UNSUPPORTED', detail: 'no --auto' } as never)
    expect(await setup().fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'PERMISSION_MODE_UNSUPPORTED', detail: 'no --auto' })
    vi.mocked(createAndRegisterPane).mockResolvedValueOnce({ ok: false, error: 'SPAWN_FAILED', detail: 'tmux said no' } as never)
    expect(await setup().fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'SPAWN_FAILED', detail: 'tmux said no' })
  })

  it('forks natively: the source\'s session, folder and permission, the source\'s recap waiting for the new tile', async () => {
    const { deps, fork } = setup(source({ permissionMode: 'plan', bypassPermission: true, codexHome: '/codex' } as Partial<RegisteredSession>))
    expect(await fork({ agentId: 'a1', name: null, prompt: 'try the other approach' })).toEqual({ ok: true, session: pending, level: 'native' })
    expect(planFork).toHaveBeenCalledWith({ engine: 'claude', sessionId: 's1', name: expect.any(String), cwd: work },
      { asks: ['build it'], recaps: ['built', 'Ran the tests.'], lastAnswer: 'All green.' }, 'try the other approach')
    expect(vi.mocked(buildEngineLaunchArgv).mock.calls[0][1]).toMatchObject({ forkSessionId: 's1', firstPrompt: 'try the other approach', permissionMode: 'plan', bypassPermission: true, cwd: work })
    expect(vi.mocked(createAndRegisterPane).mock.calls[0][0]).toMatchObject({
      cwd: work, env: { CODEX_HOME: '/codex' }, codexHome: '/codex', permissionMode: 'plan', defaultName: expect.any(String),
      forkedFrom: { agentId: 'a1', sessionId: 's1', transcriptPath: '/t/s1.jsonl' },
    })
    expect(deps.pendingForkInherit.get('f1')).toBe('s1')
    expect(deps.prepareApiTools).toHaveBeenCalledWith(work, 'claude')
    expect(deps.announceSession).toHaveBeenCalledWith(pending)
    expect(deps.watchNewPane).toHaveBeenCalledWith('claude', pending, { runtime: { paneId: '%3' } }, ['claude'], { install: 'recipe' })
  })

  it('hands off what it remembers to an engine that cannot fork, and names the fork as asked', async () => {
    vi.mocked(planFork).mockReturnValueOnce({ ok: true, level: 'handoff', firstPrompt: 'You are continuing…' } as never)
    const { fork } = setup()
    expect(await fork({ agentId: 'a1', name: 'Builder 2', prompt: null })).toMatchObject({ level: 'handoff' })
    const options = vi.mocked(buildEngineLaunchArgv).mock.calls[0][1] as Record<string, unknown>
    expect(options).toMatchObject({ firstPrompt: 'You are continuing…' })
    expect(options).not.toHaveProperty('forkSessionId')
    expect(vi.mocked(createAndRegisterPane).mock.calls[0][0]).toMatchObject({ defaultName: 'Builder 2' })
  })

  it('a fork of an OpenClaw agent keeps its handoff for typing', async () => {
    const realPlan = await vi.importActual<typeof import('../../lib/forkAgent.js')>('../../lib/forkAgent.js')
    const realLaunch = await vi.importActual<typeof import('../../lib/engineLaunch.js')>('../../lib/engineLaunch.js')
    vi.mocked(planFork).mockImplementationOnce(realPlan.planFork)
    // The argv the pane really gets, without the install step whose recipe this spec stubs.
    vi.mocked(buildEngineLaunchArgv).mockImplementationOnce((engine, options) => realLaunch.buildEngineLaunchArgv(engine, { ...options, installIfMissing: undefined }))
    const { fork } = setup(source({ engine: 'openclaw', sessionId: 'agent:main:harness-a1' }))
    expect(await fork({ agentId: 'a1', name: null, prompt: 'next' })).toMatchObject({ level: 'handoff' })
    const pane = vi.mocked(createAndRegisterPane).mock.calls[0]![0]
    expect(pane.firstTask).toEqual(expect.stringContaining('next'))
    expect(pane.argv(1).some(arg => arg.includes(pane.firstTask!))).toBe(false)
  })

  it('forks an agent with no session from what little it has, and opens a native fork with no first prompt', async () => {
    const { deps, fork } = setup(source({ sessionId: '', transcriptPath: undefined } as Partial<RegisteredSession>))
    await fork({ agentId: 'a1', name: null, prompt: null })
    expect(vi.mocked(planFork).mock.calls[0][1]).toEqual({ asks: [], recaps: [], lastAnswer: undefined })
    expect(vi.mocked(buildEngineLaunchArgv).mock.calls[0][1]).not.toHaveProperty('firstPrompt')
    expect(vi.mocked(createAndRegisterPane).mock.calls[0][0]).toMatchObject({ forkedFrom: { agentId: 'a1' }, env: undefined, permissionMode: null, bypassPermission: false })
    expect(deps.pendingForkInherit.size).toBe(0)
    // A session without a transcript on record still forks from its session.
    await setup(source({ transcriptPath: undefined } as Partial<RegisteredSession>)).fork({ agentId: 'a1', name: null, prompt: null })
    expect(vi.mocked(createAndRegisterPane).mock.calls[1][0]).toMatchObject({ forkedFrom: { agentId: 'a1', sessionId: 's1' } })
  })

  // A fork launched without the overrides a restart and a resume rebuild from the row: a Codex agent
  // moved back off a grid lost `-c model_provider=…` and its model, and the fork came back on Codex's
  // default model where a restart came back on the agent's own.
  it('launches with the row\'s own-login overrides, as a restart and a resume do, the harness and named agent its own', async () => {
    vi.mocked(installedDsh).mockReturnValue({ manifest: { name: 'Blender' } } as never)
    const relaunchOverrides = vi.fn(async () => ({
      ok: true as const,
      overrides: { env: { CODEX_HOME: '/codex', MODEL_ENV: 'x' }, extraArgs: ['-c', 'model_provider="openai"', '-m', 'gpt-6'], clearEnv: ['HARNESS_DSH'] },
    }))
    const row = source({ engine: 'codex', codexHome: '/codex', subscriptionModel: 'gpt-6', dsh: 'blender', agent: 'reviewer', startedBy: 'agent' } as Partial<RegisteredSession>)
    await setup(row, { relaunchOverrides }).fork({ agentId: 'a1', name: null, prompt: null })
    // The harness's runtime is the fork's own and so is its named agent: neither is rebuilt from the row. The fork
    // is the forker's, not the agent's that started its source: it carries no pull request line for that.
    expect(relaunchOverrides).toHaveBeenCalledWith(row, expect.objectContaining({ codexHome: '/codex', subscriptionModel: 'gpt-6', dsh: null, agent: null, startedBy: null }), expect.any(Function), undefined, expect.stringContaining('harness-codex-'))
    expect(vi.mocked(createAndRegisterPane).mock.calls[0][0]).not.toHaveProperty('startedBy')
    expect(vi.mocked(buildEngineLaunchArgv).mock.calls[0][1]).toMatchObject({
      extraArgs: ['-c', 'model_provider="openai"', '-m', 'gpt-6', '--dsh', '--agent', 'reviewer'],
      // What the harness's launch provides is never cleared under it.
      clearEnv: expect.not.arrayContaining(['HARNESS_DSH']),
    })
    expect(vi.mocked(createAndRegisterPane).mock.calls[0][0]).toMatchObject({ env: { CODEX_HOME: '/codex', MODEL_ENV: 'x', HARNESS_DSH: 'blender' }, codexHome: '/codex' })
    vi.mocked(installedDsh).mockReset().mockReturnValue(undefined)
    // A launch the row cannot be given (a saved API since removed) is refused before any pane opens.
    vi.mocked(createAndRegisterPane).mockClear()
    const refused = vi.fn(async () => ({ ok: false as const, error: 'API_UNAVAILABLE', detail: 'gone' }))
    expect(await setup(source(), { relaunchOverrides: refused }).fork({ agentId: 'a1', name: null, prompt: null })).toEqual({ ok: false, error: 'API_UNAVAILABLE', detail: 'gone' })
    expect(createAndRegisterPane).not.toHaveBeenCalled()
  })

  it('forks OpenCode with eager version facts while optional code is unavailable', async () => {
    const { loadEngine } = await import('../../engines/inProcess.js')
    vi.mocked(loadEngine).mockResolvedValue(null)
    await setup(source({ agent: 'reviewer' })).fork({ agentId: 'a1', name: null, prompt: null })
    expect(supportsNamedAgent).toHaveBeenLastCalledWith('claude', null)
    await setup(source({ engine: 'opencode', agent: 'reviewer' })).fork({ agentId: 'a1', name: null, prompt: null })
    expect(supportsNamedAgent).toHaveBeenLastCalledWith('opencode', 2)
    expect(createAndRegisterPane).toHaveBeenCalledTimes(2)
    expect(loadEngine).not.toHaveBeenCalled()
  })

  it('carries the harness and the named agent over, when the engine still takes it', async () => {
    vi.mocked(installedDsh).mockReturnValue({ manifest: { name: 'Blender' } } as never)
    vi.mocked(createAndRegisterPane).mockResolvedValue({ ok: true, spawned: { runtime: { paneId: '%3' } }, pending: { ...pending, dsh: 'blender' } } as never)
    vi.mocked(enginePathOverride).mockReturnValueOnce('/opt/claude' as never)
    const { deps, fork } = setup(source({ dsh: 'blender', dshRuntime: 'harness-claude-x', agent: 'reviewer' } as Partial<RegisteredSession>))
    await fork({ agentId: 'a1', name: null, prompt: null })
    expect(vi.mocked(buildEngineLaunchArgv).mock.calls[0][1]).toMatchObject({ extraArgs: ['--dsh', '--agent', 'reviewer'], harnessNode: true, installIfMissing: undefined })
    expect(vi.mocked(createAndRegisterPane).mock.calls[0][0]).toMatchObject({ dsh: 'blender', agent: 'reviewer', label: 'Blender', env: { HARNESS_DSH: 'blender' } })
    expect(deps.attach).toHaveBeenCalled()
    vi.mocked(supportsNamedAgent).mockReturnValueOnce(false)
    await setup(source({ agent: 'reviewer' } as Partial<RegisteredSession>)).fork({ agentId: 'a1', name: null, prompt: null })
    expect(vi.mocked(buildEngineLaunchArgv).mock.calls[1][1]).toMatchObject({ extraArgs: undefined })
    vi.mocked(installedDsh).mockReset().mockReturnValue(undefined)
  })
})
