import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { harnessPath } from '../../config/harnessHome.js'
import { installedDsh } from '../../dsh/installed.js'
import { dshSupportedEngines } from '../../dsh/manifest.js'
import { loadEngine } from '../../engines/inProcess.js'
import { opencodeMajorVersion } from '../../engines/launchControl.js'
import type { NativeLaunchResult } from '../../engines/nativeLaunch.js'
import { createNativeLaunchPreparer } from '../../engines/prepareNativeLaunch.js'
import { AgentCreationReceiptError, AgentCreationReceipts, creationFingerprint, type AgentCreationOutcome } from '../../lib/agentCreationReceipt.js'
import type { AgentFrame } from '../../lib/agentFrame.js'
import { listedHomeOr, underHarnessProfiles } from '../../lib/claudeHomes.js'
import { MAX_FIRST_PROMPT_CHARS, permissionModeApproves, permissionModeFlags, supportsFirstPrompt, supportsNamedAgent, unsupportedLaunchModelFlag } from '../../lib/engineLaunch.js'
import { parseGridLaunchOverride } from '../../lib/gridLaunchWire.js'
import { parseNewAgentModel } from '../../lib/newAgentModel.js'
import { parseProjectFolder, prepareNewFolder, ProjectFolderError, type GitProjectFolder } from '../../lib/projectFolder.js'
import { checkFolderAgain } from '../../lib/folderCheck.js'
import { FOLDER_NOT_ANSWERING, folderNotAnswering } from '../../lib/workspaceCheck.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { WORKSPACES_OFF, type PreparedFolder } from '../api.js'
import { createLaunchRequests, WORKSPACES_WAIT_MS, type CreateAgent, type ForkAgent, type LaunchRequestDeps, type RestartAgent, type ResumeAgent } from './launches.js'
import * as pendingLaunches from './pendingLaunches.js'

/**
 * The requests that start an agent's process, answered by the core: every refusal before a pane exists,
 * what each launch is handed, the receipts that let a lost answer be asked for again, and the replies,
 * field for field. Trust records, grid reads, project folders and installed harnesses are fakes here:
 * they are tested with their own modules, and a test must never write the person's own engine config.
 */
const root = vi.hoisted(() => ({ projects: '' }))
const host = vi.hoisted(() => ({ win32: false }))
/** The login shell's environment a launch reads, where System default's homes are. */
const shell = vi.hoisted(() => ({ environment: {} as Record<string, string> }))
vi.mock('../../engines/kit/launchExecutable.js', async (real) => ({ ...await real<object>(), launchEnvironment: async () => ({ ...shell.environment }) }))
vi.mock('../../engines/kit/windowsFiles.js', async (real) => {
  const actual = await real<typeof import('../../engines/kit/windowsFiles.js')>()
  return { ...actual, hostPlatform: () => host.win32 ? 'win32' : actual.hostPlatform() }
})
// The engines' folder trust (engines/launchPrep.ts), one spy per engine.
const trust = vi.hoisted(() => ({
  claudeTrusts: vi.fn((_path: string) => false), codexTrusts: vi.fn((_path: string, _profile?: string | null) => false),
  preTrustClaudeProject: vi.fn((_path: string): unknown => undefined), preTrustCodexProject: vi.fn((_path: string, _profile?: string | null): unknown => undefined),
}))
const { claudeTrusts, codexTrusts, preTrustClaudeProject, preTrustCodexProject } = trust
vi.mock('../../engines/launchPrep.js', () => ({ folderTrust: (engine: string, profile?: string | null) => engine === 'claude'
    ? { trusts: (path: string) => trust.claudeTrusts(path), record: (path: string) => trust.preTrustClaudeProject(path) }
    : engine === 'codex' ? { trusts: (path: string) => trust.codexTrusts(path, profile), record: (path: string) => trust.preTrustCodexProject(path, profile) } : null }))
// OpenCode's version probe is its own code, loaded for an OpenCode launch alone; a test may say it could not be.
vi.mock('../../engines/inProcess.js', async (real) => {
  const actual = await real<typeof import('../../engines/inProcess.js')>()
  return { ...actual, loadEngine: vi.fn(actual.loadEngine) }
})
vi.mock('../../engines/launchControl.js', async (real) => ({ ...await real<object>(), opencodeMajorVersion: vi.fn(() => 1) }))
vi.mock('../../lib/newAgentModel.js', async (real) => ({
  ...await real<object>(), parseNewAgentModel: vi.fn(() => ({ state: 'absent' })),
}))
vi.mock('../../lib/gridLaunchWire.js', async (real) => ({ ...await real<object>(), parseGridLaunchOverride: vi.fn(() => ({ state: 'absent' })) }))
vi.mock('../../dsh/installed.js', async (real) => ({ ...await real<object>(), installedDsh: vi.fn(() => undefined) }))
vi.mock('../../dsh/manifest.js', async (real) => ({ ...await real<object>(), dshSupportedEngines: vi.fn(() => ['claude', 'codex']) }))
vi.mock('../../lib/engineLaunch.js', async (real) => ({
  ...await real<object>(),
  supportsFirstPrompt: vi.fn(() => true), supportsNamedAgent: vi.fn(() => true),
  permissionModeFlags: vi.fn(() => ['--flag']), permissionModeApproves: vi.fn(() => false),
  // The engine's own --help is never run by a spec.
  unsupportedLaunchModelFlag: vi.fn(async () => null),
}))
vi.mock('../../lib/projectFolder.js', async (real) => {
  const actual = await real<typeof import('../../lib/projectFolder.js')>()
  return { ...actual, parseProjectFolder: vi.fn(actual.parseProjectFolder), prepareNewFolder: vi.fn(async () => '/projects/prepared'), projectsRoot: vi.fn(() => root.projects) }
})
vi.mock('../../lib/workspaceCheck.js', async (real) => ({ ...await real<object>(), folderNotAnswering: vi.fn(async () => null) }))
vi.mock('../../lib/folderCheck.js', async (real) => {
  const actual = await real<typeof import('../../lib/folderCheck.js')>()
  return { ...actual, checkFolderAgain: vi.fn(actual.checkFolderAgain) }
})
/** The folder workspaces make for what git makes: a worktree where Harness makes them, a clone in the projects folder,
 *  the folder itself on its branch. */
const gitFolder = (project: GitProjectFolder): PreparedFolder => ({ ok: true,
  cwd: project.source === 'worktree' ? join(root.projects, 'worktrees', 'repo', 'feature') : project.source === 'remote' ? join(root.projects, project.name) : project.gitSource })

const CREATION = 'creation-0123456789abcdef'
/** Where the models service resolves a new agent's grid model (core/api.ts `ModelsPort.launchTarget`). */
const resolveNewAgentModel = vi.fn<LaunchRequestDeps['modelTarget']>()
const session = (agentId = 'a1', over: Partial<RegisteredSession> = {}) => ({ agentId, sessionId: `${agentId}-session`, engine: 'claude', ...over }) as RegisteredSession
const frameOf = (s: RegisteredSession) => ({ id: s.agentId }) as unknown as AgentFrame
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

let dir: string
let stores = 0
const stopRequests: Array<() => void> = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'launches-'))
  root.projects = join(dir, 'harnesses')
  mkdirSync(root.projects)
  shell.environment = { HOME: join(dir, 'home') }
})
afterEach(() => {
  stopRequests.splice(0).forEach(stop => stop())
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

function setup(over: Partial<LaunchRequestDeps> = {}, launches: { create?: CreateAgent | null; fork?: ForkAgent | null; resume?: ResumeAgent | null; restart?: RestartAgent | null } = {}) {
  const create = launches.create === undefined ? vi.fn(async () => ({ ok: true as const, session: session('new-agent') })) : launches.create
  const fork = launches.fork === undefined ? vi.fn(async () => ({ ok: true as const, session: session('forked'), level: 'native' as const })) : launches.fork
  const resume = launches.resume === undefined ? vi.fn(async () => ({ ok: true as const, session: session('a1'), resumed: true })) : launches.resume
  const restart = launches.restart === undefined ? vi.fn(async () => ({ ok: true as const, session: session('a1'), resumed: false })) : launches.restart
  const known = new Map([['new-agent', session('new-agent')], ['forked', session('forked')], ['a1', session('a1')]])
  // Workspaces in the edge host, which make every folder git makes (services/workspaces.ts).
  const workspaces = { ...WORKSPACES_OFF, ready: vi.fn(() => true), prepareFolder: vi.fn(async (project: GitProjectFolder, _options: { cloneFallback: boolean }) => gitFolder(project)) }
  const deps: LaunchRequestDeps = {
    receipts: new AgentCreationReceipts(join(dir, `receipts-${++stores}`)),
    createAgent: () => create, forkAgent: () => fork, resumeAgent: () => resume, restartAgent: () => restart,
    byAgent: (id) => known.get(id), toProject: vi.fn(async (s: RegisteredSession) => frameOf(s)),
    modelTarget: resolveNewAgentModel,
    stoppedAgent: () => undefined,
    workspaces: () => workspaces,
    ...over,
  }
  const requests = createLaunchRequests(deps)
  stopRequests.push(requests.stop)
  const replies: Array<Record<string, unknown>> = []
  const reply = (result: Record<string, unknown>) => { replies.push(result) }
  return {
    deps, create, fork, resume, restart, replies, requests, workspaces,
    // An app of the owner's own unless a test says otherwise: anyone else may name only a Codex home this machine lists.
    ask: async (payload: Record<string, unknown>, local = true, ownerApp = true) => { await requests.create(payload, { local, ownerApp }, reply); return replies.at(-1) },
    status: async (payload: Record<string, unknown>) => { await requests.createStatus(payload, { local: true }, reply); return replies.at(-1) },
    // An app of the owner's own unless a test says otherwise: only that asker may change an agent's launch flags.
    relaunch: async (type: string, payload: Record<string, unknown>, asker: { ownerApp: boolean } = { ownerApp: true }) => { await requests.relaunch(type, payload, reply, asker); return replies.at(-1) },
    forkAsk: async (payload: Record<string, unknown>) => { await requests.fork(payload, reply); return replies.at(-1) },
  }
}

describe('agent_create, refused before any pane exists', () => {
  it('keeps a selected model pending before native preparation, then dispatches its fresh resolution once', async () => {
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
    const grid = { networkId: 'fixture', networkName: 'Fixture', baseUrl: 'http://fixture.invalid', apiKey: 'fixture' }
    resolveNewAgentModel.mockResolvedValueOnce(null).mockResolvedValue(grid)
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => ({ ok: true, dispatch }))
    const run = setup({ prepareCreate })
    const input = { creationId: CREATION, engine: 'claude', cwd: '/fixture/work', prompt: 'original prompt' }
    await run.ask(input)
    await vi.waitFor(() => expect(run.replies[0]).toMatchObject({ state: 'pending', held: { service: 'models' } }))
    expect(prepareCreate).not.toHaveBeenCalled()
    await run.ask(input)
    await vi.waitFor(() => expect(run.replies[1]).toMatchObject({ state: 'created' }))
    expect(prepareCreate).toHaveBeenCalledWith(expect.objectContaining({ grid, prompt: 'original prompt' }), expect.any(Object), { local: true, creationId: CREATION })
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it('names models when its selected-model request rejects before native preparation', async () => {
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
    const prepareCreate = vi.fn()
    const run = setup({ prepareCreate, modelTarget: async () => { throw Error('models disconnected') } })
    await run.ask({ creationId: CREATION, engine: 'claude', cwd: '/fixture/work' })
    await vi.waitFor(() => expect(run.replies[0]).toMatchObject({ state: 'pending', held: { service: 'models' } }))
    expect(prepareCreate).not.toHaveBeenCalled()
  })

  it.each(['model', 'native'] as const)('retains durable cancellation while %s preparation settles', async phase => {
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    const run = setup({
      modelTarget: async () => {
        if (phase === 'model') run.deps.receipts.cancelIntent(CREATION)
        return { networkId: 'fixture', networkName: 'Fixture', baseUrl: 'http://fixture.invalid', apiKey: 'fixture' }
      },
      prepareCreate: async () => {
        run.deps.receipts.cancelIntent(CREATION)
        return { ok: true, dispatch }
      },
    })
    await run.ask({ creationId: CREATION, engine: 'claude', cwd: '/fixture/work' })
    await vi.waitFor(() => expect(run.replies[0]).toMatchObject({ state: 'cancelled' }))
    expect(dispatch).not.toHaveBeenCalled()
  })

  it.each(['refused', 'bare refusal', 'held', 'uncertain dispatch'] as const)('records native preparation outcomes truthfully: %s', async outcome => {
    const dispatch = vi.fn(async () => ({ ok: false as const, error: 'SPAWN_FAILED' }))
    const run = setup({ prepareCreate: async () => outcome === 'uncertain dispatch' ? { ok: true, dispatch }
      : outcome === 'held' ? { ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native' }
      : { ok: false, error: 'PERMISSION_MODE_UNSUPPORTED', ...(outcome === 'refused' ? { detail: 'Unsupported fixture mode.' } : {}) } })
    const payload = { creationId: CREATION, engine: 'claude', cwd: '/fixture/work' }
    await run.ask(payload)
    await vi.waitFor(() => expect(run.replies).toHaveLength(1))
    expect(run.replies[0]).toMatchObject(outcome === 'held' ? { state: 'pending', held: { service: 'native', detail: 'Waiting for launch preparation.' } }
      : outcome === 'uncertain dispatch' ? { state: 'unconfirmed' } : { state: 'failed', failure: { code: 'PERMISSION_MODE_UNSUPPORTED' } })
    await run.ask(payload)
    await vi.waitFor(() => expect(run.replies).toHaveLength(2))
    expect(dispatch).toHaveBeenCalledTimes(outcome === 'uncertain dispatch' ? 1 : 0)
  })

  it('fences a prepared native dispatch if receipt authority changes before invocation', async () => {
    let prepare!: Parameters<typeof pendingLaunches.createPendingLaunches>[0]['prepare']
    const factory = pendingLaunches.createPendingLaunches
    vi.spyOn(pendingLaunches, 'createPendingLaunches').mockImplementation(deps => { prepare = deps.prepare; return factory(deps) })
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    setup({ prepareCreate: async () => ({ ok: true, dispatch }) })
    let current = true
    const ready = await prepare({ kind: 'native-create-v1', input: { engine: 'claude', cwd: '/fixture/work' },
      label: 'harness-claude-fixture', local: false }, { id: CREATION, current: () => current, hold: vi.fn() })
    expect(ready).not.toBeNull()
    current = false
    expect(await ready!()).toEqual({ state: 'unconfirmed' })
    expect(dispatch).not.toHaveBeenCalled()
    expect(preTrustClaudeProject).not.toHaveBeenCalled()
  })

  it('hands the native-create preparation its intent\'s id, for a folder and for a new project', async () => {
    // The row records the intent that made it, so a launch the guard held can read its first task back from it.
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => ({ ok: true, dispatch }))
    const prepareEngine = vi.fn<NonNullable<LaunchRequestDeps['prepareEngine']>>(async () => ({ ok: true, launch: {} as never }))
    const { ask, deps } = setup({ prepareCreate, prepareEngine })
    await ask({ creationId: CREATION, engine: 'claude', cwd: '/fixture/work' }, false)
    await vi.waitFor(() => expect(deps.receipts.status(CREATION)).toEqual({ state: 'created', agentId: 'new-agent' }))
    await ask({ creationId: `${CREATION}-new`, engine: 'codex', projectSource: 'new', projectName: 'scratch1' })
    await vi.waitFor(() => expect(deps.receipts.status(`${CREATION}-new`)).toEqual({ state: 'created', agentId: 'new-agent' }))
    expect(prepareCreate.mock.calls.map(([, , context]) => context)).toStrictEqual([
      { local: false, creationId: CREATION }, { local: true, creationId: `${CREATION}-new` }])
  })

  it('recovers native and later service holds with the same request label and original authority', async () => {
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>().mockResolvedValueOnce({ ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native', detail: 'Waiting for installation.' })
      .mockResolvedValueOnce({ ok: false, error: 'GRID_UNAVAILABLE', unavailable: 'models', detail: 'Waiting for models.' })
      .mockImplementation(async (_input, authority) => ({ ok: true, dispatch: async () => { expect(authority.current()).toBe(true); return dispatch() } }))
    const first = setup({ prepareCreate })
    // There: the owner's app's Codex home is looked at, and one that is not starts on System default.
    const profile = join(dir, 'profile')
    mkdirSync(profile)
    const input = { creationId: CREATION, engine: 'codex', cwd: '/fixture/work', codexHome: profile, prompt: 'fixture first prompt' }
    await first.ask(input, false)
    await vi.waitFor(() => expect(first.replies[0]).toMatchObject({ state: 'pending', held: { service: 'native' } }))
    const label = prepareCreate.mock.calls[0]![1].label
    const saved = first.deps.receipts.pendingIntent(CREATION)!
    expect(saved.request).toMatchObject({ local: false, label, input: { prompt: 'fixture first prompt', codexHome: profile } })
    first.requests.stop()
    const second = setup({ prepareCreate, receipts: first.deps.receipts })
    await second.ask(input, true)
    await vi.waitFor(() => expect(second.replies[0]).toMatchObject({ state: 'pending', held: { service: 'models' } }))
    await second.ask(input, true)
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce())
    expect(prepareCreate.mock.calls.every(([, authority]) => authority.label === label && authority.id === CREATION)).toBe(true)
    expect(first.create).not.toHaveBeenCalled()
    expect(second.create).not.toHaveBeenCalled()
    expect(first.deps.receipts.status(CREATION)).toEqual({ state: 'created', agentId: 'new-agent' })
    expect(preTrustCodexProject).not.toHaveBeenCalled()
    await second.ask(input)
    await settle()
    expect(dispatch).toHaveBeenCalledOnce()
  })
  // Remove takes a home off its list, and may delete it, while a create waits: the create's home is asked again as it
  // launches, by the create's own rule for its asker (#5896). Each launches here as a core started again goes on with what
  // was held.
  it('a create held on native launches on System default once its home left the list meanwhile', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const listed = new Set(['/homes/claude', '/homes/codex']), owned = join(dir, 'codex-owned')
    mkdirSync(owned)
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    let holding = true
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => holding
      ? { ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native' } : { ok: true, dispatch })
    const lists = { listedHomeOr: (_engine: string, home: string) => listed.has(home) ? home : null }
    const first = setup({ prepareCreate, ...lists })
    await first.ask({ creationId: `${CREATION}-1`, engine: 'claude', cwd: '/w', claudeHome: '/homes/claude' })
    await first.ask({ creationId: `${CREATION}-2`, engine: 'codex', cwd: '/w', codexHome: '/homes/codex' }, true, false)
    await first.ask({ creationId: `${CREATION}-3`, engine: 'codex', cwd: '/w', codexHome: owned })
    await vi.waitFor(() => expect(first.replies.filter((reply) => reply.state === 'pending')).toHaveLength(3))
    expect(prepareCreate.mock.calls.map(([input]) => input.claudeHome ?? input.codexHome)).toEqual(['/homes/claude', '/homes/codex', owned])
    first.requests.stop()
    listed.clear()
    rmSync(owned, { recursive: true })
    holding = false
    const held = prepareCreate.mock.calls.length
    setup({ prepareCreate, ...lists, receipts: first.deps.receipts }).requests.open()
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(3))
    expect(prepareCreate.mock.calls.slice(held).map(([input]) => ['claudeHome' in input, input.codexHome])).toEqual([[false, null], [false, null], [false, null]])
    expect(log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('[launch]')).sort()).toEqual([
      '[launch] claude home not listed · System default', '[launch] codex home not listed · System default', '[launch] codex home not there · System default'])
  })

  it('a create held for its project folder launches on System default once its home left the list meanwhile', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const listed = new Set(['/homes/claude']), lists = { listedHomeOr: (_engine: string, home: string) => listed.has(home) ? home : null }
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => ({ ok: true, dispatch }))
    const first = setup({ prepareCreate, ...lists })
    first.workspaces.ready.mockReturnValue(false)
    await first.ask({ creationId: CREATION, engine: 'claude', claudeHome: '/homes/claude', projectSource: 'worktree', gitSource: '/repo', branchName: 'feature' })
    await vi.waitFor(() => expect(first.replies[0]).toMatchObject({ state: 'pending', held: { service: 'workspaces' } }))
    first.requests.stop()
    listed.clear()
    setup({ prepareCreate, ...lists, receipts: first.deps.receipts }).requests.open()
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce())
    expect('claudeHome' in prepareCreate.mock.calls[0][0]).toBe(false)
    expect(log).toHaveBeenCalledWith('[launch] claude home not listed · System default')
  })

  it('a create held for its model launches on System default once its home left the list meanwhile', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
    resolveNewAgentModel.mockResolvedValueOnce(null).mockResolvedValue({ networkId: 'fixture', networkName: 'Fixture', baseUrl: 'http://fixture.invalid', apiKey: 'fixture' })
    const listed = new Set(['/homes/claude']), lists = { listedHomeOr: (_engine: string, home: string) => listed.has(home) ? home : null }
    const first = setup(lists)
    await first.ask({ creationId: CREATION, engine: 'claude', cwd: '/w', claudeHome: '/homes/claude' })
    await vi.waitFor(() => expect(first.replies[0]).toMatchObject({ state: 'pending', held: { service: 'models' } }))
    first.requests.stop()
    listed.clear()
    const second = setup({ ...lists, receipts: first.deps.receipts })
    second.requests.open()
    await vi.waitFor(() => expect(second.create).toHaveBeenCalledOnce())
    expect('claudeHome' in vi.mocked(second.create!).mock.calls[0][0]).toBe(false)
    expect(log).toHaveBeenCalledWith('[launch] claude home not listed · System default')
  })

  // The list's look is synchronous: a tool's Codex home is never looked at on a drive that does not answer, at its create or
  // as it launches after a hold.
  it.each(['native', 'model'] as const)('a tool\'s Codex create held for its %s whose home\'s drive does not answer as it launches is refused, as at its create', async (hold) => {
    if (hold === 'model') {
      vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
      resolveNewAgentModel.mockResolvedValueOnce(null).mockResolvedValue({ networkId: 'fixture', networkName: 'Fixture', baseUrl: 'http://fixture.invalid', apiKey: 'fixture' })
    }
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    let holding = true
    const prepareCreate = hold === 'native' ? vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => holding
      ? { ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native' } : { ok: true, dispatch }) : undefined
    const listedHomeOr = (_engine: string, home: string) => home
    const first = setup({ prepareCreate, listedHomeOr })
    await first.ask({ creationId: CREATION, engine: 'codex', cwd: '/w', codexHome: '/far/codex' }, true, false)
    await vi.waitFor(() => expect(first.replies[0]).toMatchObject({ state: 'pending', held: { service: hold === 'model' ? 'models' : 'native' } }))
    first.requests.stop()
    holding = false
    vi.mocked(folderNotAnswering).mockResolvedValue({ ok: false, error: 'CWD_NOT_FOUND', detail: 'not answering' })
    const second = setup({ prepareCreate, listedHomeOr, receipts: first.deps.receipts })
    second.requests.open()
    await vi.waitFor(() => expect(second.deps.receipts.status(CREATION)).toMatchObject({ state: 'failed', error: 'INVALID_CODEX_HOME' }))
    expect(dispatch).not.toHaveBeenCalled()
    expect(second.create).not.toHaveBeenCalled()
  })

  // A held create's home is asked by its create's own rule: one under Harness's claude-profiles that is not listed is refused,
  // there or not, never started on System default. An old Desktop's "Add Claude account" saved by a core that took any folder
  // there would otherwise launch on System default, and its `/login` replace System default's sign-in (#5896).
  it.each(['native', 'model'] as const)('a Claude create held for its %s whose home under Harness\'s claude-profiles is not listed as it launches is refused, as at its create', async (hold) => {
    if (hold === 'model') {
      vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
      resolveNewAgentModel.mockResolvedValueOnce(null).mockResolvedValue({ networkId: 'fixture', networkName: 'Fixture', baseUrl: 'http://fixture.invalid', apiKey: 'fixture' })
    }
    const named = join(harnessPath('claude-profiles'), '7'), listed = new Set([named])
    const listedHomeOr = (_engine: string, home: string) => listed.has(home) ? home : null
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    let holding = true
    const prepareCreate = hold === 'native' ? vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => holding
      ? { ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native' } : { ok: true, dispatch }) : undefined
    const first = setup({ prepareCreate, listedHomeOr, underHarnessProfiles })
    await first.ask({ creationId: CREATION, engine: 'claude', cwd: '/w', claudeHome: named })
    await vi.waitFor(() => expect(first.replies[0]).toMatchObject({ state: 'pending', held: { service: hold === 'model' ? 'models' : 'native' } }))
    first.requests.stop()
    holding = false
    listed.clear()
    const second = setup({ prepareCreate, listedHomeOr, underHarnessProfiles, receipts: first.deps.receipts })
    second.requests.open()
    await vi.waitFor(() => expect(second.deps.receipts.status(CREATION))
      .toMatchObject({ state: 'failed', error: 'INVALID_CLAUDE_HOME', detail: 'claudeHome is not a Claude profile of this machine' }))
    expect(dispatch).not.toHaveBeenCalled()
    expect(second.create).not.toHaveBeenCalled()
    expect(existsSync(named)).toBe(false)
  })

  // The list's look is synchronous, and a held create asks it at every retry: a Claude home is never looked at on a drive
  // that does not answer (43 s on Windows, past the master's heartbeat), at its create or as it launches after a hold, as
  // Codex's is not. Refused, as Codex's is.
  it('a Claude home on a drive that does not answer is refused at its create and as a held create launches, never looked at', async () => {
    const listedHomeOr = vi.fn((_engine: string, home: string) => home === '/far/claude' ? home : null)
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    let holding = true
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => holding
      ? { ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native' } : { ok: true, dispatch })
    const first = setup({ prepareCreate, listedHomeOr })
    await first.ask({ creationId: CREATION, engine: 'claude', cwd: '/w', claudeHome: '/far/claude' })
    await vi.waitFor(() => expect(first.replies[0]).toMatchObject({ state: 'pending', held: { service: 'native' } }))
    first.requests.stop()
    holding = false
    listedHomeOr.mockClear()
    vi.mocked(folderNotAnswering).mockImplementation(async (path) => path === '/far/claude' ? { ok: false, error: 'CWD_NOT_FOUND', detail: 'not answering' } : null)
    const second = setup({ prepareCreate, listedHomeOr, receipts: first.deps.receipts })
    second.requests.open()
    await vi.waitFor(() => expect(second.deps.receipts.status(CREATION))
      .toMatchObject({ state: 'failed', error: 'INVALID_CLAUDE_HOME', detail: 'claudeHome is not a Claude profile of this machine' }))
    expect(await second.ask({ engine: 'claude', cwd: '/w', claudeHome: '/far/claude' }))
      .toStrictEqual({ error: 'INVALID_CLAUDE_HOME', detail: 'claudeHome is not a Claude profile of this machine' })
    expect(listedHomeOr).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
    expect(second.create).not.toHaveBeenCalled()
  })

  it('an engine it does not know, a folder it cannot read, or a cwd that is not an absolute path', async () => {
    const { ask, create } = setup()
    expect(await ask({ cwd: '/w' })).toStrictEqual({ error: 'INVALID_ENGINE' })
    expect(await ask({ engine: 'gpt', cwd: '/w' })).toStrictEqual({ error: 'INVALID_ENGINE' })
    expect(await ask({ engine: 'claude', projectSource: 'bogus' })).toStrictEqual({ error: 'INVALID_PROJECT_SOURCE', detail: 'Choose a project.' })
    vi.mocked(parseProjectFolder).mockImplementationOnce(() => { throw new Error('unexpected') })
    expect(await ask({ engine: 'claude', projectSource: 'new' })).toStrictEqual({ error: 'INVALID_PROJECT_SOURCE' })
    expect(await ask({ engine: 'terminal', projectSource: 'new', creationId: CREATION }))
      .toStrictEqual({ error: 'INVALID_PROJECT_SOURCE', detail: 'a terminal opens in a folder, it does not prepare one' })
    expect(await ask({ engine: 'claude', cwd: 'relative/path' })).toStrictEqual({ error: 'INVALID_CWD' })
    expect(await ask({ engine: 'claude' })).toStrictEqual({ error: 'INVALID_CWD' })
    expect(await ask({ engine: 'terminal', cwd: 'relative' })).toStrictEqual({ error: 'INVALID_CWD' })
    expect(create).not.toHaveBeenCalled()
  })

  it('on a machine that cannot launch, a creation id that is not one, and a folder asked for without a receipt or beside a cwd', async () => {
    expect(await setup({}, { create: null }).ask({ engine: 'claude', cwd: '/w' })).toStrictEqual({ error: 'UNSUPPORTED_ON_REMOTE' })
    const { ask } = setup()
    expect(await ask({ engine: 'claude', cwd: '/w', creationId: 'short' })).toStrictEqual({ error: 'INVALID_CREATION_ID' })
    expect(await ask({ engine: 'claude', projectSource: 'new' })).toStrictEqual({ error: 'INVALID_PROJECT_SOURCE' })
    expect(await ask({ engine: 'claude', projectSource: 'new', creationId: CREATION, cwd: '/w' })).toStrictEqual({ error: 'INVALID_PROJECT_SOURCE' })
  })

  it('a model or grid that is not one, a grid for a terminal, and a codexHome anywhere but on codex without a grid', async () => {
    const { ask, create } = setup()
    vi.mocked(parseNewAgentModel).mockReturnValueOnce({ state: 'invalid', detail: 'no such model' } as never)
    expect(await ask({ engine: 'claude', cwd: '/w' })).toStrictEqual({ error: 'INVALID_GRID', detail: 'no such model' })
    vi.mocked(parseGridLaunchOverride).mockReturnValueOnce({ state: 'invalid', reason: 'no baseUrl' } as never)
    expect(await ask({ engine: 'claude', cwd: '/w' })).toStrictEqual({ error: 'INVALID_GRID', detail: 'no baseUrl' })
    vi.mocked(parseGridLaunchOverride).mockReturnValueOnce({ state: 'ok', override: { networkId: 'g' } } as never)
    expect(await ask({ engine: 'terminal' })).toStrictEqual({ error: 'INVALID_GRID', detail: 'a terminal has no engine to point at a grid' })
    const codexHomeRefused = { error: 'INVALID_CODEX_HOME', detail: 'codexHome is only valid for codex, without a grid' }
    expect(await ask({ engine: 'claude', cwd: '/w', codexHome: '/homes/codex' })).toStrictEqual(codexHomeRefused)
    vi.mocked(parseGridLaunchOverride).mockReturnValueOnce({ state: 'ok', override: { networkId: 'g' } } as never)
    expect(await ask({ engine: 'codex', cwd: '/w', codexHome: '/homes/codex' })).toStrictEqual(codexHomeRefused)
    expect(create).not.toHaveBeenCalled()
    // One that is not a plain absolute path is not a codexHome at all, and is dropped rather than refused.
    for (const codexHome of ['relative', '/with\nnewline', `/${'x'.repeat(4096)}`, 7]) await ask({ engine: 'claude', cwd: '/w', codexHome })
    expect(vi.mocked(create!).mock.calls.map(([input]) => input.codexHome)).toEqual([null, null, null, null])
  })

  it('claudeHome is refused for codex and with a grid (INVALID_CLAUDE_HOME), and dropped when it is not a plain absolute path', async () => {
    const { ask, create } = setup()
    const refused = { error: 'INVALID_CLAUDE_HOME', detail: 'claudeHome is only valid for claude, without a grid' }
    expect(await ask({ engine: 'codex', cwd: '/w', claudeHome: '/homes/claude' })).toStrictEqual(refused)
    vi.mocked(parseGridLaunchOverride).mockReturnValueOnce({ state: 'ok', override: { networkId: 'g' } } as never)
    expect(await ask({ engine: 'claude', cwd: '/w', claudeHome: '/homes/claude' })).toStrictEqual(refused)
    expect(create).not.toHaveBeenCalled()
    for (const claudeHome of ['relative', '/with\nnewline', `/${'x'.repeat(4096)}`, 7]) await ask({ engine: 'claude', cwd: '/w', claudeHome })
    expect(vi.mocked(create!).mock.calls.map(([input]) => 'claudeHome' in input)).toEqual([false, false, false, false])
  })

  // A home no longer listed (a removed account's) starts on System default, as at a resume (#5895, #5896), from anyone.
  it('a listed claudeHome is used, and any other starts on System default with a line that names no folder', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { ask, create } = setup({ listedHomeOr: (_engine, home) => home === '/homes/listed' ? home : null, underHarnessProfiles: () => false })
    for (const ownerApp of [true, false]) expect(await ask({ engine: 'claude', cwd: '/w', claudeHome: '/homes/other' }, true, ownerApp)).toStrictEqual({ agent: { id: 'new-agent' } })
    await ask({ engine: 'claude', cwd: '/w', claudeHome: '/homes/listed' })
    expect(vi.mocked(create!).mock.calls.map(([input]) => input.claudeHome)).toEqual([undefined, undefined, '/homes/listed'])
    expect(log.mock.calls.filter(([line]) => String(line).startsWith('[launch]'))).toEqual([
      ['[launch] claude home not listed · System default'], ['[launch] claude home not listed · System default']])
  })

  // An old Desktop's "Add Claude account" names claude-profiles/<n> and creates an agent there to `/login` before it is
  // linked, and Claude Code makes the folder at that `/login`: on System default it would replace System default's sign-in.
  // With the deps as core/main.ts wires them.
  it('an unlisted folder under Harness\'s claude-profiles is refused, there or not, and nothing is made', async () => {
    const { ask, create } = setup({ listedHomeOr, underHarnessProfiles })
    const profiles = harnessPath('claude-profiles'), there = join(profiles, '3'), named = join(profiles, '4')
    mkdirSync(there, { recursive: true })
    writeFileSync(join(there, '.claude.json'), '{}')
    try {
      for (const claudeHome of [there, named]) {
        expect(await ask({ engine: 'claude', cwd: '/w', claudeHome }, true, false), claudeHome)
          .toStrictEqual({ error: 'INVALID_CLAUDE_HOME', detail: 'claudeHome is not a Claude profile of this machine' })
      }
      expect(create).not.toHaveBeenCalled()
      expect(existsSync(named)).toBe(false)
    } finally {
      rmSync(there, { recursive: true, force: true })
    }
  })

  // A home's settings run commands as the owner, so a tool (`harness new`, a package, an MCP server) is held to the list: one
  // it does not hold starts on System default, as at a resume (#5895, #5896).
  it('a codexHome from anyone but the owner\'s app is launched as its listed folder, an unlisted one on System default, and one that is no path is refused', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    // The folder the look at it found: a link is followed once, there.
    const listed = vi.fn((_engine: string, home: string) => ['/homes/listed', '/homes/link'].includes(home) ? '/homes/listed' : null)
    const { ask, create } = setup({ listedHomeOr: listed })
    const refused = { error: 'INVALID_CODEX_HOME', detail: 'codexHome is not a Codex profile of this machine' }
    // One that is no plain absolute path is refused: dropped, the agent would run on another account.
    for (const codexHome of ['relative', '\\\\server\\share\\.codex', '/with\nnewline', 7]) {
      expect(await ask({ engine: 'codex', cwd: '/w', codexHome }, true, false), String(codexHome)).toStrictEqual(refused)
    }
    expect(create).not.toHaveBeenCalled()

    expect(await ask({ engine: 'codex', cwd: '/w', codexHome: '/homes/other' }, true, false)).toStrictEqual({ agent: { id: 'new-agent' } })
    await ask({ engine: 'codex', cwd: '/w', codexHome: '/homes/listed' }, true, false)
    // A link can be pointed elsewhere by the time it is launched, and at every resume after that.
    await ask({ engine: 'codex', cwd: '/w', codexHome: '/homes/link' }, true, false)
    // A client with no home to name sends none, or null.
    await ask({ engine: 'codex', cwd: '/w' }, true, false)
    await ask({ engine: 'codex', cwd: '/w', codexHome: null }, true, false)
    expect(vi.mocked(create!).mock.calls.map(([input]) => input.codexHome)).toEqual([null, '/homes/listed', '/homes/listed', null, null])
    expect(log.mock.calls.filter(([line]) => String(line).startsWith('[launch]'))).toEqual([['[launch] codex home not listed · System default']])
  })

  // The person's own home, moved by CODEX_HOME or CLAUDE_CONFIG_DIR in the login shell, is System default: no account's, so
  // never on the list. Moved off it all the same, the agent left the person's own home.
  // Claude Code keys its sign-in to its home's text, so a link to that folder launches by the shell's own text, for both engines.
  it('a tool\'s codexHome on System default\'s own home, moved by the login shell, is launched by the shell\'s own text, through a link too, and nothing is logged', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const own = join(dir, 'codex-work'), link = join(dir, 'codex-link')
    mkdirSync(own)
    symlinkSync(own, link)
    shell.environment = { ...shell.environment, CODEX_HOME: own }
    const { ask, create } = setup({ listedHomeOr: () => null })
    for (const codexHome of [own, link]) expect(await ask({ engine: 'codex', cwd: '/w', codexHome }, true, false)).toStrictEqual({ agent: { id: 'new-agent' } })
    expect(vi.mocked(create!).mock.calls.map(([input]) => input.codexHome)).toEqual([own, own])
    expect(log.mock.calls.filter(([line]) => String(line).startsWith('[launch]'))).toEqual([])
  })

  it('a claudeHome on System default\'s own home, moved by the login shell, is launched by the shell\'s own text, through a link too, and nothing is logged', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const own = join(dir, 'claude-work'), link = join(dir, 'claude-link')
    mkdirSync(own)
    symlinkSync(own, link)
    shell.environment = { ...shell.environment, CLAUDE_CONFIG_DIR: own }
    const { ask, create } = setup({ listedHomeOr: () => null, underHarnessProfiles: () => false })
    for (const ownerApp of [true, false]) {
      for (const claudeHome of [own, link]) expect(await ask({ engine: 'claude', cwd: '/w', claudeHome }, true, ownerApp)).toStrictEqual({ agent: { id: 'new-agent' } })
    }
    expect(vi.mocked(create!).mock.calls.map(([input]) => input.claudeHome)).toEqual([own, own, own, own])
    expect(log.mock.calls.filter(([line]) => String(line).startsWith('[launch]'))).toEqual([])
  })

  it('the owner\'s app starts Codex in any folder that is there, listed or not, without the list, and on System default where none is', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const listed = vi.fn(() => null)
    const { ask, create } = setup({ listedHomeOr: listed })
    const there = join(dir, 'codex-there'), file = join(dir, 'codex-file'), gone = join(dir, 'codex-gone')
    mkdirSync(there)
    writeFileSync(file, '')
    for (const codexHome of [there, file, gone]) expect(await ask({ engine: 'codex', cwd: '/w', codexHome })).toStrictEqual({ agent: { id: 'new-agent' } })
    expect(vi.mocked(create!).mock.calls.map(([input]) => input.codexHome)).toEqual([there, null, null])
    expect(listed).not.toHaveBeenCalled()
    expect(log.mock.calls.filter(([line]) => String(line).startsWith('[launch]'))).toEqual([
      ['[launch] codex home not there · System default'], ['[launch] codex home not there · System default']])
  })

  // Its look would wait on the drive (43 s on Windows): the owner's app's home there is launched as it was, looked at once.
  it('the owner\'s app\'s codexHome on a drive that does not answer is launched as named', async () => {
    const { ask, create } = setup()
    vi.mocked(checkFolderAgain).mockResolvedValueOnce('not-answering')
    await ask({ engine: 'codex', cwd: '/w', codexHome: '/far/codex' })
    expect(checkFolderAgain).toHaveBeenCalledExactlyOnceWith('/far/codex')
    expect(vi.mocked(create!).mock.calls[0][0]).toMatchObject({ codexHome: '/far/codex' })
  })

  // The look at the home is synchronous: on a drive whose computer does not answer it held the core for 43 s on Windows.
  it('a tool\'s codexHome on a drive that does not answer is refused before the list is asked', async () => {
    const listed = vi.fn((_engine: string, home: string) => home)
    const { ask, create } = setup({ listedHomeOr: listed })
    vi.mocked(folderNotAnswering).mockResolvedValueOnce({ ok: false, error: 'CWD_NOT_FOUND', detail: 'not answering' })
    expect(await ask({ engine: 'codex', cwd: '/w', codexHome: '/homes/listed' }, true, false)).toMatchObject({ error: 'INVALID_CODEX_HOME' })
    expect(folderNotAnswering).toHaveBeenCalledWith('/homes/listed')
    expect(listed).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  // #4183: on Windows a profile folder is `C:\\…`; the check that wanted a leading '/' dropped every one, so the agent ran on
  // the default account and reported its quota.
  it('on Windows a drive-letter codexHome or claudeHome reaches the create input, and a POSIX one is dropped', async () => {
    host.win32 = true
    try {
      // A tool's, which the list answers for: the owner's app's would be looked at, and on this computer is not there.
      const { ask, create } = setup({ listedHomeOr: (_engine, home) => home })
      await ask({ engine: 'codex', cwd: '/w', codexHome: 'C:\\Users\\u\\.codex-work' }, true, false)
      await ask({ engine: 'claude', cwd: '/w', claudeHome: 'C:\\Users\\u\\.claude-work' })
      await ask({ engine: 'claude', cwd: '/w', claudeHome: '/Users/u/.claude-work' })
      const inputs = vi.mocked(create!).mock.calls.map(([input]) => input)
      expect(inputs[0]).toMatchObject({ codexHome: 'C:\\Users\\u\\.codex-work' })
      expect(inputs[1]).toMatchObject({ claudeHome: 'C:\\Users\\u\\.claude-work' })
      expect('claudeHome' in inputs[2]).toBe(false)
    } finally {
      host.win32 = false
    }
  })

  it('claudeHome reaches the create input', async () => {
    const { ask, create } = setup()
    await ask({ engine: 'claude', cwd: '/w', claudeHome: '/homes/claude' })
    expect(vi.mocked(create!).mock.calls[0][0]).toMatchObject({ engine: 'claude', claudeHome: '/homes/claude' })
  })

  it('agent_create takes a --local folder for OpenClaw only, absolute and there', async () => {
    const { ask, create } = setup()
    const folder = join(dir, 'run')
    mkdirSync(folder)
    writeFileSync(join(dir, 'file'), '')
    expect(await ask({ engine: 'codex', cwd: '/w', openclawLocal: folder })).toEqual({ error: 'INVALID_LOCAL_FOLDER', detail: '--local is for OpenClaw only.' })
    expect(await ask({ engine: 'openclaw', cwd: '/w', openclawLocal: '/nowhere' })).toEqual({ error: 'INVALID_LOCAL_FOLDER', detail: '/nowhere is not a folder.' })
    for (const openclawLocal of ['relative', 7, `${folder}\n`, `/${'x'.repeat(4096)}`, join(dir, 'file')]) {
      expect(await ask({ engine: 'openclaw', cwd: '/w', openclawLocal })).toMatchObject({ error: 'INVALID_LOCAL_FOLDER' })
    }
    // Never dropped onto the shared state folder: a conversation opened as it was takes no folder of its own.
    expect(await ask({ engine: 'openclaw', cwd: '/w', openclawLocal: folder, resumeSessionId: 'agent:main:harness-1' })).toMatchObject({ error: 'INVALID_SESSION' })
    expect(create).not.toHaveBeenCalled()
    await ask({ engine: 'openclaw', cwd: '/w', openclawLocal: folder })
    expect(vi.mocked(create!).mock.calls.at(-1)![0]).toMatchObject({ engine: 'openclaw', openclawLocal: folder })
    await ask({ engine: 'openclaw', cwd: '/w', openclawLocal: null })
    expect(vi.mocked(create!).mock.calls.at(-1)![0]).not.toHaveProperty('openclawLocal')
  })

  it('a harness that is not an id, not installed here, a viewer, or not for this engine', async () => {
    const { ask, create } = setup()
    expect(await ask({ engine: 'claude', cwd: '/w', dsh: 'not an id' })).toStrictEqual({ error: 'INVALID_DSH', detail: 'dsh must be an owner/name id' })
    expect(await ask({ engine: 'claude', cwd: '/w', dsh: 7 })).toStrictEqual({ error: 'INVALID_DSH', detail: 'dsh must be an owner/name id' })
    expect(await ask({ engine: 'claude', cwd: '/w', dsh: 'acme/notes' })).toStrictEqual({ error: 'INVALID_DSH', detail: 'acme/notes is not installed on this machine' })
    vi.mocked(installedDsh).mockReturnValueOnce({ id: 'acme/viewer', manifest: { kind: 'viewer' } } as never)
    expect(await ask({ engine: 'claude', cwd: '/w', dsh: 'acme/viewer' })).toStrictEqual({ error: 'INVALID_DSH', detail: 'acme/viewer is a viewer package, not an agent' })
    vi.mocked(installedDsh).mockReturnValueOnce({ id: 'acme/notes', manifest: { kind: 'agent' } } as never)
    expect(await ask({ engine: 'pi', cwd: '/w', dsh: 'acme/notes' })).toStrictEqual({ error: 'INVALID_DSH', detail: 'acme/notes supports claude, codex; pi is not compatible' })
    expect(create).not.toHaveBeenCalled()
  })

  it('a first prompt that is not text, too long, or for an engine that cannot take one', async () => {
    const { ask, create } = setup()
    expect(await ask({ engine: 'claude', cwd: '/w', prompt: 7 })).toStrictEqual({ error: 'INVALID_PROMPT', detail: 'prompt must be a string' })
    expect(await ask({ engine: 'claude', cwd: '/w', prompt: 'x'.repeat(MAX_FIRST_PROMPT_CHARS + 1) }))
      .toStrictEqual({ error: 'PROMPT_TOO_LONG', detail: `prompt is longer than ${MAX_FIRST_PROMPT_CHARS} characters` })
    vi.mocked(supportsFirstPrompt).mockReturnValueOnce(false)
    expect(await ask({ engine: 'claude', cwd: '/w', prompt: 'fix it' })).toMatchObject({ error: 'PROMPT_UNSUPPORTED' })
    expect(create).not.toHaveBeenCalled()
  })

  it('a named agent that is not a name, or one its engine cannot open as (OpenCode v2 counts as cannot)', async () => {
    const { ask, create } = setup()
    expect(await ask({ engine: 'claude', cwd: '/w', agent: '../reviewer' })).toStrictEqual({ error: 'INVALID_AGENT', detail: 'agent must be 1-64 letters, digits, `-` or `_`' })
    expect(await ask({ engine: 'claude', cwd: '/w', agent: 7 })).toMatchObject({ error: 'INVALID_AGENT' })
    vi.mocked(supportsNamedAgent).mockReturnValueOnce(false)
    vi.mocked(opencodeMajorVersion).mockResolvedValueOnce(2)
    expect(await ask({ engine: 'opencode', cwd: '/w', agent: 'reviewer' })).toMatchObject({ error: 'AGENT_UNSUPPORTED' })
    expect(supportsNamedAgent).toHaveBeenLastCalledWith('opencode', 2)
    expect(create).not.toHaveBeenCalled()
  })

  it('validates a named OpenCode launch without optional code', async () => {
    const { ask, create } = setup()
    vi.mocked(loadEngine).mockResolvedValue(null)
    await ask({ engine: 'opencode', cwd: '/w', agent: 'reviewer' })
    expect(create).toHaveBeenCalledOnce()
    await ask({ engine: 'claude', cwd: '/w', agent: 'reviewer' })
    expect(loadEngine).not.toHaveBeenCalled()
  })

  it('a permission mode the engine does not have, and a conversation to resume that is not one or comes with new-conversation choices', async () => {
    const { ask, create } = setup()
    vi.mocked(permissionModeFlags).mockReturnValueOnce(null as never)
    expect(await ask({ engine: 'claude', cwd: '/w', permissionMode: 'yolo' })).toStrictEqual({ error: 'INVALID_PERMISSION_MODE', detail: 'claude has no permission mode "yolo"' })
    expect(await ask({ engine: 'claude', cwd: '/w', permissionMode: 7 })).toStrictEqual({ error: 'INVALID_PERMISSION_MODE', detail: 'claude has no permission mode 7' })
    const notASession = { error: 'INVALID_SESSION', detail: 'resumeSessionId must be a session id' }
    expect(await ask({ engine: 'claude', cwd: '/w', resumeSessionId: '../x' })).toStrictEqual(notASession)
    expect(await ask({ engine: 'claude', cwd: '/w', resumeSessionId: 7 })).toStrictEqual(notASession)
    const fresh = { error: 'INVALID_SESSION', detail: 'a resumed conversation takes no new folder, grid, harness, prompt or agent' }
    expect(await ask({ engine: 'terminal', resumeSessionId: 'ses_abc' })).toStrictEqual(fresh)
    expect(await ask({ engine: 'claude', projectSource: 'new', creationId: CREATION, resumeSessionId: 'ses_abc' })).toStrictEqual(fresh)
    vi.mocked(parseGridLaunchOverride).mockReturnValueOnce({ state: 'ok', override: { networkId: 'g' } } as never)
    expect(await ask({ engine: 'claude', cwd: '/w', resumeSessionId: 'ses_abc' })).toStrictEqual(fresh)
    vi.mocked(parseNewAgentModel).mockReturnValueOnce({ state: 'ok', selection: { model: 'm', grid: 'fixture-grid' } } as never)
    expect(await ask({ engine: 'claude', cwd: '/w', resumeSessionId: 'ses_abc' })).toStrictEqual(fresh)
    vi.mocked(installedDsh).mockReturnValueOnce({ id: 'acme/notes', manifest: { kind: 'agent' } } as never)
    expect(await ask({ engine: 'claude', cwd: '/w', dsh: 'acme/notes', resumeSessionId: 'ses_abc' })).toStrictEqual(fresh)
    expect(await ask({ engine: 'claude', cwd: '/w', prompt: 'go', resumeSessionId: 'ses_abc' })).toStrictEqual(fresh)
    expect(await ask({ engine: 'claude', cwd: '/w', agent: 'reviewer', resumeSessionId: 'ses_abc' })).toStrictEqual(fresh)
    const takeOver = { error: 'INVALID_SESSION', detail: 'takeOver is idle, now or wait, with a resumeSessionId' }
    expect(await ask({ engine: 'claude', cwd: '/w', takeOver: 'now' })).toStrictEqual(takeOver)
    expect(await ask({ engine: 'claude', cwd: '/w', resumeSessionId: 'ses_abc', takeOver: 'later' })).toStrictEqual(takeOver)
    expect(create).not.toHaveBeenCalled()
  })

  it('a new OpenClaw agent takes a first task and a folder, and an OpenClaw conversation is resumed by its full key', async () => {
    const { ask, create } = setup()
    // The key a new agent opens (`harness-<agentId>`) is the launch's own choice, not a resume: the task and folder go with it.
    await ask({ engine: 'openclaw', cwd: '/w', prompt: 'Fix the parser' })
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ engine: 'openclaw', cwd: '/w', prompt: 'Fix the parser', resumeSessionId: null }))
    for (const key of ['agent:main:main', 'agent:main:tui-652cc362-2631-416e-bf1c-6ac369311a20']) {
      await ask({ engine: 'openclaw', cwd: '/w', resumeSessionId: key })
      expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ engine: 'openclaw', resumeSessionId: key }))
    }
    // Only OpenClaw's ids have colons, and only in its key's shape.
    const notASession = { error: 'INVALID_SESSION', detail: 'resumeSessionId must be a session id' }
    expect(await ask({ engine: 'claude', cwd: '/w', resumeSessionId: 'agent:main:main' })).toStrictEqual(notASession)
    expect(await ask({ engine: 'openclaw', cwd: '/w', resumeSessionId: 'agent:main:../x' })).toStrictEqual(notASession)
  })

  it('a starter that is not another agent: absent is the person, anything else is refused', async () => {
    const { ask, create } = setup()
    const refused = { error: 'INVALID_STARTED_BY', detail: 'startedBy is agent, or absent for the person' }
    expect(await ask({ engine: 'claude', cwd: '/w', startedBy: 'person' })).toStrictEqual(refused)
    expect(await ask({ engine: 'claude', cwd: '/w', startedBy: true })).toStrictEqual(refused)
    // Which harness started it: an agent id, and only beside startedBy agent.
    const noParent = { error: 'INVALID_STARTED_BY', detail: 'parentAgentId is the agent id of the harness that started it, with startedBy agent' }
    expect(await ask({ engine: 'claude', cwd: '/w', parentAgentId: 'a1' })).toStrictEqual(noParent)
    expect(await ask({ engine: 'claude', cwd: '/w', startedBy: 'agent', parentAgentId: '../a1' })).toStrictEqual(noParent)
    expect(await ask({ engine: 'claude', cwd: '/w', startedBy: 'agent', parentAgentId: 7 })).toStrictEqual(noParent)
    expect(create).not.toHaveBeenCalled()
  })
})

describe('agent_create, launched', () => {
  it('hands the creator every choice, as one input, and answers with the new agent\'s frame', async () => {
    vi.mocked(installedDsh).mockReturnValueOnce({ id: 'acme/notes', manifest: { kind: 'agent' } } as never)
    vi.mocked(permissionModeApproves).mockReturnValueOnce(true)
    const { ask, create } = setup()
    const profile = join(dir, 'codex')
    mkdirSync(profile)
    const reply = await ask({ engine: 'codex', cwd: '/w', codexHome: profile, dsh: 'acme/notes', prompt: '  fix the build  ', name: '  Builder  ',
      agent: 'reviewer', permissionMode: 'auto' })
    expect(reply).toStrictEqual({ agent: { id: 'new-agent' } })
    expect(create).toHaveBeenCalledWith({ engine: 'codex', cwd: '/w', bypassPermission: true, permissionMode: 'auto', grid: null, codexHome: profile,
      dsh: 'acme/notes', prompt: 'fix the build', name: 'Builder', agent: 'reviewer', resumeSessionId: null, takeOver: null })
    expect(Object.keys(vi.mocked(create!).mock.calls[0][0])).toEqual(['engine', 'cwd', 'bypassPermission', 'permissionMode', 'grid', 'codexHome', 'dsh', 'prompt', 'name', 'agent', 'resumeSessionId', 'takeOver'])
  })

  it('hands on that another agent started it, and nothing for the person, so their receipts\' fingerprints stay as they were', async () => {
    const { ask, create } = setup()
    await ask({ engine: 'claude', cwd: '/w', startedBy: 'agent' })
    await ask({ engine: 'claude', cwd: '/w', startedBy: null })
    const [byAgent, byPerson] = vi.mocked(create!).mock.calls.map(([input]) => input)
    expect(byAgent).toMatchObject({ engine: 'claude', cwd: '/w', startedBy: 'agent' })
    expect(Object.keys(byPerson!)).not.toContain('startedBy')
  })

  it('hands a Claude launch its model and effort, and nothing for default, so older receipts\' fingerprints stay as they were', async () => {
    const { ask, create } = setup()
    await ask({ engine: 'claude', cwd: '/w', model: 'opus', effort: 'high' })
    await ask({ engine: 'claude', cwd: '/w', model: 'default', effort: 'default' })
    await ask({ engine: 'claude', cwd: '/w' })
    const [routed, byDefault, plain] = vi.mocked(create!).mock.calls.map(([input]) => input)
    expect(routed).toMatchObject({ engine: 'claude', launchModel: { model: 'opus', effort: 'high' } })
    expect(Object.keys(byDefault!)).not.toContain('launchModel')
    expect(Object.keys(plain!)).not.toContain('launchModel')
  })

  it('routes a qualified model to one Codex launch and leaves the next at its default', async () => {
    const { ask, create } = setup()
    await ask({ engine: 'codex', cwd: '/w', model: 'qwen/qwen4-35b-a3b' })
    await ask({ engine: 'codex', cwd: '/w' })
    const [first, next] = vi.mocked(create!).mock.calls.map(([input]) => input)
    expect(first).toMatchObject({ engine: 'codex', launchModel: { model: 'qwen/qwen4-35b-a3b', effort: null } })
    expect(next).not.toHaveProperty('launchModel')
  })

  it('refuses a launch model before any receipt when the installed engine lacks a flag, and proceeds when it has them', async () => {
    const { ask, create, deps } = setup()
    vi.mocked(unsupportedLaunchModelFlag).mockResolvedValueOnce('--effort')
    expect(await ask({ engine: 'claude', cwd: '/w', creationId: CREATION, model: 'opus', effort: 'high' }))
      .toMatchObject({ error: 'LAUNCH_MODEL_UNSUPPORTED', detail: expect.stringContaining('--effort') })
    expect(unsupportedLaunchModelFlag).toHaveBeenCalledWith('claude', { model: 'opus', effort: 'high' })
    expect(create).not.toHaveBeenCalled()
    expect(deps.receipts.has(CREATION, 'any')).toBe(false)
    expect(deps.receipts.pendingIntent(CREATION)).toBeFalsy()
    // The same creation id is then free to start the agent without them.
    vi.mocked(unsupportedLaunchModelFlag).mockResolvedValueOnce(null)
    await ask({ engine: 'claude', cwd: '/w', creationId: CREATION, model: 'opus', effort: 'high' })
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(vi.mocked(create!).mock.calls[0][0]).toMatchObject({ launchModel: { model: 'opus', effort: 'high' } })
  })

  it('refuses a launch model its engine cannot take, a malformed one, and one beside a grid or a resumed conversation', async () => {
    const { ask, create } = setup()
    expect(await ask({ engine: 'opencode', cwd: '/w', model: 'gpt-5' })).toMatchObject({ error: 'LAUNCH_MODEL_UNSUPPORTED', detail: expect.stringContaining('opencode') })
    expect(await ask({ engine: 'claude', cwd: '/w', model: 'opus; ls' })).toMatchObject({ error: 'INVALID_LAUNCH_MODEL' })
    expect(await ask({ engine: 'claude', cwd: '/w', effort: 'enormous' })).toMatchObject({ error: 'INVALID_LAUNCH_MODEL' })
    vi.mocked(parseGridLaunchOverride).mockReturnValueOnce({ state: 'ok', override: { networkName: 'g' } } as never)
    expect(await ask({ engine: 'claude', cwd: '/w', model: 'opus' })).toMatchObject({ error: 'INVALID_LAUNCH_MODEL', detail: expect.stringContaining('grid') })
    vi.mocked(parseNewAgentModel).mockReturnValueOnce({ state: 'ok', selection: { model: 'm', grid: 'g' } })
    expect(await ask({ engine: 'claude', cwd: '/w', model: 'opus' })).toMatchObject({ error: 'INVALID_LAUNCH_MODEL' })
    expect(await ask({ engine: 'claude', cwd: '/w', resumeSessionId: 'abc12345', model: 'opus' })).toMatchObject({ error: 'INVALID_SESSION' })
    expect(create).not.toHaveBeenCalled()
  })

  it('hands on which harness here started it, and leaves out one this machine does not know', async () => {
    const { ask, create } = setup()
    await ask({ engine: 'claude', cwd: '/w', startedBy: 'agent', parentAgentId: 'a1' })
    // Closed and forgotten while it ran `harness new`: its child still starts, beside nothing.
    await ask({ engine: 'claude', cwd: '/w', startedBy: 'agent', parentAgentId: 'gone' })
    await ask({ engine: 'claude', cwd: '/w', startedBy: 'agent', parentAgentId: null })
    const [known, unknown, none] = vi.mocked(create!).mock.calls.map(([input]) => input)
    expect(known).toMatchObject({ startedBy: 'agent', parentAgentId: 'a1' })
    expect(Object.keys(unknown!)).not.toContain('parentAgentId')
    expect(Object.keys(none!)).not.toContain('parentAgentId')
  })

  // An older Desktop's New agent still sends its Browser checkbox: a sandboxed Chrome starts beside the agent
  // (services/agentBrowser.ts). Only true asks for one.
  it('hands on an older Desktop\'s browser: true, and nothing for any other value', async () => {
    const { ask, create } = setup()
    await ask({ engine: 'claude', cwd: '/w', browser: true })
    await ask({ engine: 'claude', cwd: '/w', browser: 'yes' })
    await ask({ engine: 'claude', cwd: '/w' })
    const [ticked, odd, none] = vi.mocked(create!).mock.calls.map(([input]) => input)
    expect(ticked).toMatchObject({ browser: true })
    expect(Object.keys(odd!)).not.toContain('browser')
    expect(Object.keys(none!)).not.toContain('browser')
  })

  it('opens a terminal in the home folder, bypasses permission unless told not to, and takes blank choices as none', async () => {
    const { ask, create } = setup()
    vi.mocked(parseGridLaunchOverride).mockReturnValueOnce({ state: 'absent' } as never).mockReturnValueOnce({ state: 'ok', override: { networkId: 'g' } } as never)
    await ask({ engine: 'terminal' })
    await ask({ engine: 'claude', cwd: '/w', bypassPermission: false, prompt: '   ', name: '  ', dsh: null, agent: null, permissionMode: null, resumeSessionId: null, takeOver: null })
    await ask({ engine: 'claude', cwd: '/w', resumeSessionId: 'ses_abc', takeOver: 'idle' })
    const inputs = vi.mocked(create!).mock.calls.map(([input]) => input)
    expect(inputs[0]).toMatchObject({ engine: 'terminal', cwd: homedir(), bypassPermission: true })
    expect(inputs[1]).toMatchObject({ cwd: '/w', bypassPermission: false, prompt: null, name: null, grid: { networkId: 'g' } })
    expect(inputs[2]).toMatchObject({ resumeSessionId: 'ses_abc', takeOver: 'idle' })
  })

  it('points a model picked by name at its grid as read now, or says the model is unavailable', async () => {
    const { ask, create } = setup()
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'm', grid: 'fixture-grid' } } as never)
    resolveNewAgentModel.mockResolvedValueOnce({ networkId: 'resolved' } as never).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('offline'))
    await ask({ engine: 'claude', cwd: '/w' })
    expect(vi.mocked(create!).mock.calls[0][0].grid).toEqual({ networkId: 'resolved' })
    const unavailable = { error: 'GRID_UNAVAILABLE', detail: 'The selected model is unavailable. Choose another model or refresh the list.' }
    expect(await ask({ engine: 'claude', cwd: '/w' })).toStrictEqual(unavailable)
    expect(await ask({ engine: 'claude', cwd: '/w' })).toStrictEqual(unavailable)
    expect(create).toHaveBeenCalledOnce()
  })

  it('passes a refusal on with its cause when it has one', async () => {
    const refused = setup({}, { create: vi.fn(async () => ({ ok: false as const, error: 'SPAWN_FAILED', detail: 'tmux: no server' })) })
    expect(await refused.ask({ engine: 'claude', cwd: '/w' })).toStrictEqual({ error: 'SPAWN_FAILED', detail: 'tmux: no server' })
    const bare = setup({}, { create: vi.fn(async () => ({ ok: false as const, error: 'ENGINE_MISSING' })) })
    expect(await bare.ask({ engine: 'claude', cwd: '/w' })).toStrictEqual({ error: 'ENGINE_MISSING' })
  })
})

describe('agent_create with a receipt', () => {
  it('keeps a temporary model outage pending across receipt readers instead of completing it as failed', async () => {
    const { ask, create, replies, status } = setup()
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
    resolveNewAgentModel.mockRejectedValueOnce(new Error('fixture models disconnected'))
    await ask({ engine: 'claude', cwd: '/fixture/work', creationId: CREATION })
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    expect(create).not.toHaveBeenCalled()
    expect(replies[0]).toMatchObject({ creationId: CREATION, state: 'pending', held: { service: 'models', detail: expect.any(String) } })
    expect(await status({ creationId: CREATION })).toMatchObject({ state: 'pending', held: { service: 'models' } })
    const recovered = new AgentCreationReceipts(join(dir, `receipts-${stores}`))
    expect(recovered.status(CREATION)).toMatchObject({ state: 'pending', held: { service: 'models' } })
  })

  it('recovers the original request and authorization after restart, then returns the same created agent', async () => {
    const { ask, replies, deps, create } = setup()
    const cwd = join(root.projects, 'remote-request'); mkdirSync(cwd)
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
    resolveNewAgentModel.mockRejectedValueOnce(new Error('disconnected'))
    await ask({ engine: 'claude', cwd, prompt: 'Keep this task', creationId: CREATION }, false)
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    const recovered = createLaunchRequests({ ...deps, receipts: new AgentCreationReceipts(join(dir, `receipts-${stores}`)) })
    stopRequests.push(recovered.stop)
    const target = { networkId: 'fixture-grid', networkName: 'Fixture', baseUrl: 'http://fixture.invalid/v1', apiKey: 'rotated-key' }
    resolveNewAgentModel.mockResolvedValue(target)
    await recovered.recover()
    expect(create).not.toHaveBeenCalled()
    recovered.open()
    await recovered.recover()
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ cwd, prompt: 'Keep this task', grid: target }))
    expect(preTrustClaudeProject).not.toHaveBeenCalled()
    const answer = vi.fn()
    await recovered.createStatus({ creationId: CREATION }, { local: true }, answer)
    expect(answer).toHaveBeenCalledWith({ creationId: CREATION, state: 'created', agent: { id: 'new-agent' } })
    await recovered.recover()
    expect(create).toHaveBeenCalledOnce()
  })

  it('cancels an undispatched model request durably and refuses a late create with the same ID', async () => {
    const { ask, requests, create, replies } = setup()
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
    resolveNewAgentModel.mockResolvedValue(null)
    await ask({ engine: 'claude', cwd: '/fixture/work', creationId: CREATION })
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    const answer = vi.fn()
    await requests.cancelCreate({ creationId: CREATION }, { local: true }, answer)
    expect(answer).toHaveBeenLastCalledWith({ creationId: CREATION, state: 'cancelled' })
    resolveNewAgentModel.mockResolvedValue({ networkId: 'fixture-grid' } as never)
    requests.open(); await requests.recover()
    await ask({ engine: 'claude', cwd: '/fixture/work', creationId: CREATION })
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(replies[1]).toEqual({ creationId: CREATION, state: 'cancelled' })
    expect(create).not.toHaveBeenCalled()
  })

  it('reads a completed receipt before checking mutable package or native version state', async () => {
    const { ask, replies, create } = setup()
    vi.mocked(installedDsh).mockReturnValue({ id: 'fixture/package', manifest: { kind: 'agent', name: 'Fixture' } } as never)
    await ask({ engine: 'claude', cwd: '/fixture/work', dsh: 'fixture/package', agent: 'named', creationId: CREATION })
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    vi.mocked(installedDsh).mockReturnValue(undefined)
    vi.mocked(supportsNamedAgent).mockReturnValue(false)
    await ask({ engine: 'claude', cwd: '/fixture/work', dsh: 'fixture/package', agent: 'named', creationId: CREATION })
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(replies[1]).toEqual(replies[0])
    expect(create).toHaveBeenCalledOnce()
  })

  it('keeps both reply shapes for a create and answers a retry with the same launch', async () => {
    const request = { engine: 'claude', cwd: '/w' }
    expect(await setup().ask(request)).toStrictEqual({ agent: { id: 'new-agent' } })
    let finish!: (value: { ok: true; session: RegisteredSession }) => void
    const create = vi.fn(() => new Promise<{ ok: true; session: RegisteredSession }>((resolve) => { finish = resolve }))
    const { ask, replies, status } = setup({}, { create })
    await ask({ ...request, creationId: CREATION })
    expect(replies).toEqual([])
    expect(await status({ creationId: CREATION })).toStrictEqual({ creationId: CREATION, state: 'pending' })
    finish({ ok: true, session: session('new-agent') })
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(replies[1]).toStrictEqual({ creationId: CREATION, state: 'created', agent: { id: 'new-agent' } })
    expect(Object.keys(replies[1])).toEqual(['creationId', 'state', 'agent'])
    await ask({ ...request, creationId: CREATION })
    await vi.waitFor(() => expect(replies).toHaveLength(3))
    expect(replies[2]).toStrictEqual(replies[1])
    expect(create).toHaveBeenCalledOnce()
    // The same id for another launch is a conflict, never a second process.
    await ask({ engine: 'codex', cwd: '/w', creationId: CREATION })
    expect(replies.at(-1)).toStrictEqual({ error: 'CREATION_CONFLICT' })
  })

  it('keeps both reply shapes for a create refusal and records an uncertain launch as unconfirmed', async () => {
    const refused = setup({}, { create: vi.fn(async () => ({ ok: false as const, error: 'ENGINE_MISSING', detail: 'Codex is not installed.' })) })
    const request = { engine: 'codex', cwd: '/w' }
    expect(await refused.ask(request)).toStrictEqual({ error: 'ENGINE_MISSING', detail: 'Codex is not installed.' })
    await refused.ask({ ...request, creationId: CREATION })
    await vi.waitFor(() => expect(refused.replies).toHaveLength(2))
    expect(refused.replies[1]).toStrictEqual({ creationId: CREATION, state: 'failed', failure: { code: 'ENGINE_MISSING', detail: 'Codex is not installed.' } })
    for (const [error, expected] of [['SPAWN_FAILED', 'unconfirmed'], ['REGISTRATION_FAILED', 'unconfirmed'], ['ENGINE_MISSING', 'failed']] as const) {
      const { ask, replies } = setup({}, { create: vi.fn(async () => ({ ok: false as const, error, detail: 'd'.repeat(3000) })) })
      await ask({ engine: 'claude', cwd: '/w', creationId: `${CREATION}-${error.toLowerCase()}`.slice(0, 64).replace(/_/g, '-') })
      await vi.waitFor(() => expect(replies).toHaveLength(1))
      expect(replies[0].state).toBe(expected)
      if (expected === 'failed') expect(replies[0]).toStrictEqual({ creationId: expect.any(String), state: 'failed', failure: { code: 'ENGINE_MISSING', detail: 'd'.repeat(2000) } })
    }
    const bare = setup({}, { create: vi.fn(async () => ({ ok: false as const, error: 'ENGINE_MISSING' })) })
    await bare.ask({ engine: 'claude', cwd: '/w', creationId: CREATION })
    await vi.waitFor(() => expect(bare.replies).toStrictEqual([{ creationId: CREATION, state: 'failed', failure: { code: 'ENGINE_MISSING' } }]))
  })

  it('prepares the project folder it was asked for, named after the harness or the engine, and launches in it', async () => {
    const { ask, create, replies } = setup()
    vi.mocked(installedDsh).mockReturnValue({ id: 'acme/notes', manifest: { kind: 'agent', name: 'Notes' } } as never)
    await ask({ engine: 'claude', projectSource: 'new', projectName: 'Docs', creationId: CREATION, dsh: 'acme/notes' })
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    expect(prepareNewFolder).toHaveBeenCalledWith({ source: 'new', name: 'Docs' }, { label: 'Notes' })
    expect(vi.mocked(create!).mock.calls[0][0].cwd).toBe('/projects/prepared')
    vi.mocked(installedDsh).mockReturnValue(undefined)
    await ask({ engine: 'pi', projectSource: 'new', creationId: `${CREATION}-pi` })
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(prepareNewFolder).toHaveBeenLastCalledWith({ source: 'new' }, { label: 'Pi' })
    expect(vi.mocked(create!).mock.calls[1][0].scmLaunchRecord).toBeNull()
  })

  it('hands the launch the SCM record the prepared workspace reported (registry `scmLaunch`)', async () => {
    const { ask, create, replies, workspaces } = setup()
    workspaces.prepareFolder.mockResolvedValueOnce({ ok: true, cwd: '/projects/prepared', scmLaunchRecord: { kind: 'git' } })
    await ask({ engine: 'claude', projectSource: 'worktree', gitSource: '/work/repo', branchRef: 'refs/heads/main', creationId: CREATION })
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    expect(vi.mocked(create!).mock.calls[0][0]).toMatchObject({ cwd: '/projects/prepared', scmLaunchRecord: { kind: 'git' } })
    // Asked of workspaces, as parsed: the core runs no git for it.
    expect(workspaces.prepareFolder).toHaveBeenCalledExactlyOnceWith({ source: 'worktree', gitSource: '/work/repo', branchRef: 'refs/heads/main' }, { cloneFallback: true })
    expect(prepareNewFolder).not.toHaveBeenCalled()
  })

  it('records a folder it could not prepare as failed, in the folder\'s own words when it has them', async () => {
    const { ask, create, replies, workspaces } = setup()
    vi.mocked(prepareNewFolder).mockRejectedValueOnce(new ProjectFolderError('PROJECT_PREPARATION_FAILED', 'Could not create it.')).mockRejectedValueOnce(new Error('disk full'))
    await ask({ engine: 'claude', projectSource: 'new', creationId: CREATION })
    await ask({ engine: 'claude', projectSource: 'new', creationId: `${CREATION}-2` })
    // Git's folders, in workspaces' words: theirs to say, as they said it.
    workspaces.prepareFolder.mockResolvedValueOnce({ ok: false, error: 'WORKTREE_FAILED', detail: 'Could not create the worktree.' })
    await ask({ engine: 'claude', projectSource: 'worktree', gitSource: '/work/repo', creationId: `${CREATION}-3` })
    // Workspaces gone while making it: named, and in words the window shows.
    workspaces.prepareFolder.mockImplementationOnce((project, options) => WORKSPACES_OFF.prepareFolder(project, options))
    await ask({ engine: 'claude', projectSource: 'remote', repositoryUrl: 'acme/app', creationId: `${CREATION}-4` })
    await vi.waitFor(() => expect(replies).toHaveLength(4))
    expect(replies.map((r) => r.failure)).toEqual([
      { code: 'PROJECT_PREPARATION_FAILED', detail: 'Could not create it.' }, { code: 'PROJECT_PREPARATION_FAILED', detail: 'Could not prepare the project folder.' },
      { code: 'WORKTREE_FAILED', detail: 'Could not create the worktree.' },
      { code: 'SERVICE_UNAVAILABLE', detail: 'Could not make the project folder. Harness\'s workspaces service did not answer. Try again in a moment.' },
    ])
    expect(create).not.toHaveBeenCalled()
  })

  it('records the folder a typed name found already there, so the apps can offer to start in it', async () => {
    const { ask, status, create, replies } = setup()
    vi.mocked(prepareNewFolder).mockRejectedValueOnce(new ProjectFolderError('PROJECT_EXISTS', '“payments” already exists.', '/projects/payments'))
    await ask({ engine: 'claude', projectSource: 'new', projectName: 'payments', creationId: CREATION })
    const refused = { creationId: CREATION, state: 'failed', failure: { code: 'PROJECT_EXISTS', detail: '“payments” already exists.', existingFolder: '/projects/payments' } }
    await vi.waitFor(() => expect(replies).toStrictEqual([refused]))
    // Kept with the receipt: asked again, the answer is the same.
    expect(await status({ creationId: CREATION })).toStrictEqual(refused)
    expect(create).not.toHaveBeenCalled()
  })

  it('lets the person\'s own clone try every way in, says which alias worked, and calls a refusal everywhere denied', async () => {
    const { ask, status, replies, workspaces } = setup()
    const remote = { engine: 'claude', projectSource: 'remote', repositoryUrl: 'https://github.com/acme/app' }
    workspaces.prepareFolder.mockResolvedValueOnce({ ok: true, cwd: '/projects/prepared', clonedVia: { alias: 'gh-work' } })
    const answer = async (payload: Record<string, unknown>) => {
      const before = replies.length
      await ask(payload)
      await vi.waitFor(() => expect(replies.length).toBeGreaterThan(before))
      return replies.at(-1)!
    }
    expect(await answer({ ...remote, creationId: CREATION })).toMatchObject({ state: 'created', agent: { id: 'new-agent' }, clonedVia: { alias: 'gh-work' } })
    expect(workspaces.prepareFolder.mock.calls.at(-1)![1]).toEqual({ cloneFallback: true })
    expect(await status({ creationId: CREATION })).toMatchObject({ clonedVia: { alias: 'gh-work' } })
    // A transport switch is no news: the account is the same.
    workspaces.prepareFolder.mockResolvedValueOnce({ ok: true, cwd: '/projects/prepared' })
    expect(await answer({ ...remote, creationId: `${CREATION}-plain` })).not.toHaveProperty('clonedVia')
    workspaces.prepareFolder.mockResolvedValueOnce({ ok: false, error: 'CLONE_FAILED', detail: 'Could not access this repository.', access: 'denied' })
    expect(await answer({ ...remote, creationId: `${CREATION}-denied` })).toStrictEqual({ creationId: `${CREATION}-denied`, state: 'failed',
      failure: { code: 'CLONE_FAILED', detail: 'Could not access this repository.', access: 'denied' } })
  })

  it('holds a create whose folder git makes while workspaces cannot make it, and makes it once, when they can', async () => {
    // An edge host restarting takes a few seconds: a create asked then waits for it, held as one waiting for its model
    // is, never failed, and nothing of its launch is claimed meanwhile.
    let clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => ({ ok: true, dispatch }))
    const prepareEngine = vi.fn<NonNullable<LaunchRequestDeps['prepareEngine']>>(async () => ({ ok: true, launch: {} as never }))
    const { ask, replies, requests, deps, workspaces } = setup({ prepareCreate, prepareEngine })
    workspaces.ready.mockReturnValue(false)
    await ask({ engine: 'claude', projectSource: 'worktree', gitSource: '/work/repo', branchRef: 'refs/heads/main', creationId: CREATION })
    const held = { service: 'workspaces', detail: 'Waiting for Harness\'s workspaces service to make the project folder. This request is saved and will continue when it is available.' }
    await vi.waitFor(() => expect(replies[0]).toMatchObject({ state: 'pending', held }))
    requests.open()
    clock += 3_000; await requests.recover()
    await vi.waitFor(() => expect(workspaces.ready).toHaveBeenCalledTimes(2))
    expect(deps.receipts.status(CREATION)).toMatchObject({ state: 'pending', held })
    expect(workspaces.prepareFolder).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
    workspaces.ready.mockReturnValue(true)
    clock += 3_000; await requests.recover()
    await vi.waitFor(() => expect(deps.receipts.status(CREATION)).toEqual({ state: 'created', agentId: 'new-agent' }))
    expect(workspaces.prepareFolder).toHaveBeenCalledOnce()
    expect(prepareCreate).toHaveBeenCalledWith(expect.objectContaining({ cwd: join(root.projects, 'worktrees', 'repo', 'feature') }), expect.anything(), { local: true, creationId: CREATION })
    // A new empty folder is the core's own, and never waits for them.
    workspaces.ready.mockReturnValue(false)
    await ask({ engine: 'claude', projectSource: 'new', creationId: `${CREATION}-new` })
    await vi.waitFor(() => expect(deps.receipts.status(`${CREATION}-new`)).toEqual({ state: 'created', agentId: 'new-agent' }))
  })

  it('refuses a create that waited ten minutes for workspaces, in words, with nothing of its launch done', async () => {
    // A process that never comes (parked, switched off, a build that never says it makes folders) must not keep a create
    // to start hours later, when nobody waits for it.
    let clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => ({ ok: true, dispatch: vi.fn() }))
    const prepareEngine = vi.fn<NonNullable<LaunchRequestDeps['prepareEngine']>>(async () => ({ ok: true, launch: {} as never }))
    const { ask, requests, deps, workspaces } = setup({ prepareCreate, prepareEngine })
    workspaces.ready.mockReturnValue(false)
    await ask({ engine: 'claude', projectSource: 'worktree', gitSource: '/work/repo', branchRef: 'refs/heads/main', creationId: CREATION })
    await vi.waitFor(() => expect(deps.receipts.status(CREATION)).toMatchObject({ state: 'pending', held: { service: 'workspaces' } }))
    requests.open()
    clock += WORKSPACES_WAIT_MS - 1_000; await requests.recover()
    await vi.waitFor(() => expect(workspaces.ready).toHaveBeenCalledTimes(2))
    expect(deps.receipts.status(CREATION)).toMatchObject({ state: 'pending', held: { service: 'workspaces' } })
    clock += 3_000; await requests.recover()
    await vi.waitFor(() => expect(deps.receipts.status(CREATION)).toMatchObject({ state: 'failed', error: 'SERVICE_UNAVAILABLE',
      detail: 'Could not make the project folder: Harness\'s workspaces service was not available for 10 minutes. Try again, or restart Harness.' }))
    expect(workspaces.prepareFolder).not.toHaveBeenCalled()
    expect(prepareCreate).not.toHaveBeenCalled()
  })

  it('holds a create on a picked model for workspaces too, once its model is known, and while they are off', async () => {
    let clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
    resolveNewAgentModel.mockResolvedValue({ networkId: 'fixture' } as never)
    let off = true
    const run = setup({ workspaces: () => off ? null : run.workspaces })
    await run.ask({ engine: 'claude', projectSource: 'remote', repositoryUrl: 'acme/app', creationId: CREATION })
    await vi.waitFor(() => expect(run.deps.receipts.status(CREATION)).toMatchObject({ state: 'pending', held: { service: 'workspaces' } }))
    expect(run.create).not.toHaveBeenCalled()
    off = false
    run.requests.open()
    clock += 3_000; await run.requests.recover()
    await vi.waitFor(() => expect(run.deps.receipts.status(CREATION)).toEqual({ state: 'created', agentId: 'new-agent' }))
    expect(vi.mocked(run.create!).mock.calls[0][0]).toMatchObject({ cwd: join(root.projects, 'app'), grid: { networkId: 'fixture' } })
  })

  it('fails a create that cannot wait for workspaces, in words the window shows', async () => {
    // No launch preparation to hold it in (a create the core makes itself): with workspaces off, said at once.
    const { ask, replies, create } = setup({ workspaces: () => null })
    await ask({ engine: 'claude', projectSource: 'branch', gitSource: '/work/repo', branchRef: 'refs/heads/feature', creationId: CREATION })
    await vi.waitFor(() => expect(replies).toStrictEqual([{ creationId: CREATION, state: 'failed', failure: { code: 'SERVICE_UNAVAILABLE',
      detail: 'Could not make the project folder. Harness\'s workspaces service did not answer. Try again in a moment.' } }]))
    expect(create).not.toHaveBeenCalled()
  })

  it('records the prepared folder of a launch that then failed, so the person can open it', async () => {
    const { ask, replies } = setup({}, { create: vi.fn(async () => ({ ok: false as const, error: 'ENGINE_MISSING' })) })
    await ask({ engine: 'claude', projectSource: 'new', creationId: CREATION })
    await vi.waitFor(() => expect(replies).toStrictEqual([{ creationId: CREATION, state: 'failed', preparedFolder: '/projects/prepared', failure: { code: 'ENGINE_MISSING' } }]))
  })

  it('waits for a new project\'s engine to be installed before making its folder, then launches in it', async () => {
    // A fresh Ubuntu VM (2026-10-12): `harness new codex scratch1` was refused at once, its folder made, saying the
    // launch would continue after the install; nothing did, and the folder then refused the same command.
    const installing = { ok: false as const, error: 'NATIVE_LAUNCH_HELD' as const, unavailable: 'native' as const, installing: true as const,
      detail: 'Installing Codex. The harness starts once it is installed.' }
    const prepareEngine = vi.fn<NonNullable<LaunchRequestDeps['prepareEngine']>>().mockResolvedValueOnce(installing)
      .mockResolvedValue({ ok: true, launch: {} as never })
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => ({ ok: true, dispatch }))
    const { ask, replies, create, deps } = setup({ prepareCreate, prepareEngine })
    const payload = { engine: 'codex', projectSource: 'new', projectName: 'scratch1', creationId: CREATION, prompt: 'Reply with pong' }
    await ask(payload)
    await vi.waitFor(() => expect(replies[0]).toMatchObject({ state: 'pending', held: { service: 'install', detail: installing.detail } }))
    expect(prepareNewFolder).not.toHaveBeenCalled()
    expect(deps.receipts.pendingIntent(CREATION)!.request).toMatchObject({ projectFolder: { source: 'new', name: 'scratch1' }, input: { cwd: '' } })
    await ask(payload)
    await vi.waitFor(() => expect(replies[1]).toMatchObject({ state: 'created', agent: { id: 'new-agent' } }))
    expect(prepareEngine).toHaveBeenCalledWith('codex', expect.objectContaining({ prompt: 'Reply with pong' }), expect.objectContaining({ id: CREATION }))
    expect(prepareNewFolder).toHaveBeenCalledOnce()
    expect(prepareCreate).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/projects/prepared', prompt: 'Reply with pong' }),
      expect.objectContaining({ id: CREATION, label: expect.stringMatching(/^harness-codex-/) }), { local: true, creationId: CREATION })
    expect(dispatch).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
  })

  it('makes no folder for a new project cancelled while its engine was being made ready', async () => {
    let prepare!: Parameters<typeof pendingLaunches.createPendingLaunches>[0]['prepare']
    const factory = pendingLaunches.createPendingLaunches
    vi.spyOn(pendingLaunches, 'createPendingLaunches').mockImplementation(deps => { prepare = deps.prepare; return factory(deps) })
    let current = true
    const prepareEngine = vi.fn<NonNullable<LaunchRequestDeps['prepareEngine']>>(async () => { current = false; return { ok: true, launch: {} as never } })
    setup({ prepareCreate: vi.fn(), prepareEngine })
    expect(await prepare({ kind: 'native-create-v1', input: { engine: 'codex', cwd: '' }, projectFolder: { source: 'new', name: 'scratch1' },
      label: 'harness-codex-fixture', local: true }, { id: CREATION, current: () => current, hold: vi.fn() })).toBeNull()
    expect(prepareNewFolder).not.toHaveBeenCalled()
  })

  it('refuses a new project for a harness it does not have at once, before any engine install or folder', async () => {
    const prepareEngine = vi.fn<NonNullable<LaunchRequestDeps['prepareEngine']>>()
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>()
    const { ask, deps } = setup({ prepareCreate, prepareEngine })
    expect(await ask({ engine: 'codex', projectSource: 'new', projectName: 'scratch1', creationId: CREATION, dsh: 'acme/notes' }))
      .toStrictEqual({ error: 'INVALID_DSH', detail: 'acme/notes is not installed on this machine' })
    expect(deps.receipts.status(CREATION)).toEqual({ state: 'missing' })
    expect(prepareEngine).not.toHaveBeenCalled()
    expect(prepareNewFolder).not.toHaveBeenCalled()
  })

  it('refuses a new project whose engine could not be installed, before any folder exists', async () => {
    const prepareEngine = vi.fn<NonNullable<LaunchRequestDeps['prepareEngine']>>(async () => ({ ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native',
      refusal: 'ENGINE_INSTALL_FAILED', detail: 'Codex could not be installed: getaddrinfo ENOTFOUND registry.npmjs.org' }))
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>()
    const { ask, replies } = setup({ prepareCreate, prepareEngine })
    await ask({ engine: 'codex', projectSource: 'new', projectName: 'scratch1', creationId: CREATION })
    await vi.waitFor(() => expect(replies).toStrictEqual([{ creationId: CREATION, state: 'failed',
      failure: { code: 'ENGINE_INSTALL_FAILED', detail: 'Codex could not be installed: getaddrinfo ENOTFOUND registry.npmjs.org' } }]))
    expect(prepareNewFolder).not.toHaveBeenCalled()
    expect(prepareCreate).not.toHaveBeenCalled()
  })

  it('removes the empty folder a new project made when nothing starts in it, and keeps one that has anything', async () => {
    const made = join(root.projects, 'scratch1')
    vi.mocked(prepareNewFolder).mockImplementation(async () => { mkdirSync(made); return made })
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => ({ ok: false, error: 'CODEX_CLI_TOO_OLD', detail: 'Update codex.' }))
    const { ask, replies } = setup({ prepareCreate })
    await ask({ engine: 'codex', projectSource: 'new', projectName: 'scratch1', creationId: CREATION })
    await vi.waitFor(() => expect(replies).toStrictEqual([{ creationId: CREATION, state: 'failed', failure: { code: 'CODEX_CLI_TOO_OLD', detail: 'Update codex.' } }]))
    expect(existsSync(made)).toBe(false)
    prepareCreate.mockImplementationOnce(async () => { writeFileSync(join(made, 'notes.md'), 'kept'); return { ok: false, error: 'CODEX_CLI_TOO_OLD' } })
    await ask({ engine: 'codex', projectSource: 'new', projectName: 'scratch1', creationId: `${CREATION}-2` })
    await vi.waitFor(() => expect(replies[1]).toStrictEqual({ creationId: `${CREATION}-2`, state: 'failed', preparedFolder: made, failure: { code: 'CODEX_CLI_TOO_OLD' } }))
    expect(existsSync(join(made, 'notes.md'))).toBe(true)
  })

  it('holds a launch whose engine Harness is installing under install', async () => {
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => ({ ok: false, error: 'NATIVE_LAUNCH_HELD',
      unavailable: 'native', installing: true, detail: 'Installing Codex. The harness starts once it is installed.' }))
    const { ask, replies } = setup({ prepareCreate })
    await ask({ engine: 'codex', cwd: '/fixture/work', creationId: CREATION })
    await vi.waitFor(() => expect(replies[0]).toMatchObject({ state: 'pending', held: { service: 'install', detail: 'Installing Codex. The harness starts once it is installed.' } }))
  })

  it('holds a create while Desktop Harness downloads its engine, and creates it once by itself when the download ends', async () => {
    // A brand-new Mac (2026-10-16): the Desktop sends agent_create as soon as its own download of Codex is under way.
    // The launch is held as an install, tried again every two seconds with nobody asking, and dispatched once.
    let downloading = true, clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const missing: NativeLaunchResult = { ok: false, error: 'NATIVE_LAUNCH_HELD', unavailable: 'native', detail: 'Not installed',
      install: { command: 'fixture-installer', source: 'fixture', executable: { names: ['codex'] } }, environment: { HOME: '/fixture/home' } }
    const inspect = vi.fn(async (): Promise<NativeLaunchResult> => downloading ? missing : { ok: true, launch: {} as never })
    const ensure = vi.fn()
    // Read as it is asked: an attempt keeps the answer it was given, whatever the test says after.
    const downloadingNow = vi.fn(async () => downloading)
    const prepareEngine = createNativeLaunchPreparer({ installations: { ensure, status: vi.fn(async () => null) }, inspect, downloading: downloadingNow })
    const dispatch = vi.fn(async () => ({ ok: true as const, session: session('new-agent') }))
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>(async () => ({ ok: true, dispatch }))
    const { ask, replies, requests, deps } = setup({ prepareCreate, prepareEngine })
    await ask({ engine: 'codex', projectSource: 'new', projectName: 'scratch1', creationId: CREATION })
    await vi.waitFor(() => expect(replies[0]).toMatchObject({ state: 'pending',
      held: { service: 'install', detail: 'Downloading Codex. The harness starts once it is downloaded.' } }))
    requests.open()
    // Still downloading: asked again and held again, nothing installed beside it, no folder, nothing created.
    clock += 3_000; await requests.recover()
    await vi.waitFor(() => expect(inspect).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(downloadingNow).toHaveBeenCalledTimes(2))
    expect(deps.receipts.status(CREATION)).toMatchObject({ state: 'pending', held: { service: 'install' } })
    expect(prepareNewFolder).not.toHaveBeenCalled()
    // The download ends: the next pass creates it.
    downloading = false
    clock += 3_000; await requests.recover()
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(deps.receipts.status(CREATION)).toEqual({ state: 'created', agentId: 'new-agent' }))
    // Once: later passes find nothing to do.
    for (let pass = 0; pass < 3; pass++) { clock += 3_000; await requests.recover() }
    await settle()
    expect(dispatch).toHaveBeenCalledOnce()
    expect(prepareNewFolder).toHaveBeenCalledOnce()
    expect(ensure).not.toHaveBeenCalled()
  })

  it('trusts only a folder it just made empty, or a worktree of a repository the engine already trusts', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = setup()
    const { ask, replies } = run
    const launch = async (payload: Record<string, unknown>, n: number) => { await ask({ creationId: `${CREATION}-${n}`, ...payload }); await vi.waitFor(() => expect(replies).toHaveLength(n)) }
    await launch({ engine: 'claude', projectSource: 'new' }, 1)
    expect(preTrustClaudeProject).toHaveBeenCalledWith('/projects/prepared')
    vi.mocked(codexTrusts).mockReturnValueOnce(true)
    await launch({ engine: 'codex', projectSource: 'worktree', gitSource: '/repo', branchName: 'feature' }, 2)
    expect(codexTrusts).toHaveBeenCalledWith('/repo', null)
    expect(preTrustCodexProject).toHaveBeenCalledWith(join(root.projects, 'worktrees', 'repo', 'feature'), null)
    await launch({ engine: 'claude', projectSource: 'worktree', gitSource: '/repo', branchName: 'feature' }, 3)
    await launch({ engine: 'claude', projectSource: 'branch', gitSource: '/repo', branchRef: 'refs/heads/main' }, 4)
    await launch({ engine: 'pi', projectSource: 'new' }, 5)
    expect(preTrustClaudeProject).toHaveBeenCalledOnce()
    expect(preTrustCodexProject).toHaveBeenCalledOnce()
    vi.mocked(preTrustClaudeProject).mockImplementationOnce(() => { throw new Error('config locked') }).mockImplementationOnce(() => { throw 'busy' })
    await launch({ engine: 'claude', projectSource: 'new' }, 6)
    await launch({ engine: 'claude', projectSource: 'new' }, 7)
    expect(console.warn).toHaveBeenCalledWith('[agent] pre-trust skipped · claude · Error')
    expect(console.warn).toHaveBeenCalledWith('[agent] pre-trust skipped · claude · string')
    expect(claudeTrusts).toHaveBeenCalledWith('/repo')
    // A worktree workspaces answered anywhere but where Harness makes worktrees is not trusted, its repository trusted or
    // not: the folder is their word, and a trust above it would cover every repository there.
    vi.mocked(claudeTrusts).mockReturnValue(true)
    for (const [n, cwd] of [[8, root.projects], [9, join(root.projects, 'worktrees')], [10, join(root.projects, 'worktreesx', 'repo')]] as const) {
      run.workspaces.prepareFolder.mockResolvedValueOnce({ ok: true, cwd })
      await launch({ engine: 'claude', projectSource: 'worktree', gitSource: '/repo', branchName: 'feature' }, n)
    }
    expect(preTrustClaudeProject).toHaveBeenCalledTimes(3)
  })

  // A Codex agent on its own profile reads its trust from THAT profile's config.toml: the trust was
  // read and written in ~/.codex alone, so it got Codex's trust prompt in a folder Harness had just made.
  it('asks and records a Codex agent\'s trust in its own profile', async () => {
    const { ask, replies } = setup()
    const empty = join(root.projects, 'fresh-profile'), profile = join(dir, 'work')
    mkdirSync(empty)
    mkdirSync(profile)
    vi.mocked(codexTrusts).mockReturnValueOnce(true)
    await ask({ creationId: `${CREATION}-1`, engine: 'codex', codexHome: profile, projectSource: 'worktree', gitSource: '/repo', branchName: 'feature' })
    await ask({ creationId: `${CREATION}-2`, engine: 'codex', codexHome: profile, cwd: empty })
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(codexTrusts).toHaveBeenCalledWith('/repo', profile)
    expect(preTrustCodexProject).toHaveBeenNthCalledWith(1, join(root.projects, 'worktrees', 'repo', 'feature'), profile)
    expect(preTrustCodexProject).toHaveBeenNthCalledWith(2, empty, profile)
  })

  it('trusts an empty workspace this machine\'s own window made in the projects folder, and nothing else', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { ask, replies } = setup()
    const empty = join(root.projects, 'fresh')
    const filled = join(root.projects, 'filled')
    mkdirSync(empty)
    mkdirSync(filled)
    writeFileSync(join(filled, 'README.md'), 'mine')
    const launch = async (payload: Record<string, unknown>, local: boolean, n: number) => { await ask({ creationId: `${CREATION}-${n}`, ...payload }, local); await vi.waitFor(() => expect(replies).toHaveLength(n)) }
    await launch({ engine: 'claude', cwd: empty }, true, 1)
    await launch({ engine: 'codex', cwd: empty }, true, 2)
    expect(preTrustClaudeProject).toHaveBeenCalledWith(empty)
    expect(preTrustCodexProject).toHaveBeenCalledWith(empty, null)
    await launch({ engine: 'claude', cwd: filled }, true, 3)
    await launch({ engine: 'claude', cwd: join(root.projects, 'missing') }, true, 4)
    await launch({ engine: 'claude', cwd: empty }, false, 5)
    await launch({ engine: 'claude', cwd: dir }, true, 6)
    await launch({ engine: 'pi', cwd: empty }, true, 7)
    vi.mocked(installedDsh).mockReturnValueOnce({ id: 'acme/notes', manifest: { kind: 'agent' } } as never)
    await launch({ engine: 'claude', cwd: empty, dsh: 'acme/notes' }, true, 8)
    expect(preTrustClaudeProject).toHaveBeenCalledOnce()
    expect(preTrustCodexProject).toHaveBeenCalledOnce()
    vi.mocked(preTrustCodexProject).mockImplementationOnce(() => { throw new Error('config locked') }).mockImplementationOnce(() => { throw 'busy' })
    await launch({ engine: 'codex', cwd: empty }, true, 9)
    await launch({ engine: 'codex', cwd: empty }, true, 10)
    expect(warn).toHaveBeenCalledWith('[agent] pre-trust skipped · codex · Error')
    expect(warn).toHaveBeenCalledWith('[agent] pre-trust skipped · codex · string')
  })

  // The look for an empty workspace is the first call on its folder: on a share whose computer does not answer it held
  // the request ~43 s on Windows, before create's own check could refuse it.
  it('refuses a workspace in the projects folder whose computer does not answer before it looks inside', async () => {
    const { ask, create, replies } = setup()
    const empty = join(root.projects, 'fresh')
    mkdirSync(empty)
    vi.mocked(folderNotAnswering).mockResolvedValueOnce({ ok: false, error: 'CWD_NOT_FOUND', detail: FOLDER_NOT_ANSWERING })
    await ask({ engine: 'claude', cwd: empty, creationId: CREATION })
    await vi.waitFor(() => expect(replies).toStrictEqual([{ creationId: CREATION, state: 'failed', failure: { code: 'CWD_NOT_FOUND', detail: FOLDER_NOT_ANSWERING } }]))
    expect(folderNotAnswering).toHaveBeenCalledExactlyOnceWith(empty)
    expect(preTrustClaudeProject).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('resolves a model picked by name inside the receipt, and holds it when it cannot be read', async () => {
    const { ask, create, replies } = setup()
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'm', grid: 'fixture-grid' } } as never)
    resolveNewAgentModel.mockResolvedValueOnce({ networkId: 'resolved' } as never).mockRejectedValueOnce(new Error('offline'))
    await ask({ engine: 'claude', cwd: '/w', creationId: CREATION })
    await ask({ engine: 'claude', cwd: '/w', creationId: `${CREATION}-2` })
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(vi.mocked(create!).mock.calls[0][0].grid).toEqual({ networkId: 'resolved' })
    expect(replies.find(reply => reply.creationId === `${CREATION}-2`)).toMatchObject({ creationId: `${CREATION}-2`, state: 'pending', held: { service: 'models' } })
  })

  it('says why a receipt could not be kept, and answers INTERNAL when the answer cannot be put together', async () => {
    const storage = setup({ receipts: { has: vi.fn(() => false), creator: vi.fn(), createdLaunchModel: vi.fn(() => null), runIntent: vi.fn(), pendingIntents: vi.fn(), pendingIntent: vi.fn(), cancelIntent: vi.fn(), status: vi.fn(), run: vi.fn(() => { throw new AgentCreationReceiptError('CREATION_STORAGE_FAILED') }) } })
    expect(await storage.ask({ engine: 'claude', cwd: '/w', creationId: CREATION })).toStrictEqual({ error: 'CREATION_STORAGE_FAILED' })
    const broken = setup({ receipts: { has: vi.fn(() => false), creator: vi.fn(), createdLaunchModel: vi.fn(() => null), runIntent: vi.fn(), pendingIntents: vi.fn(), pendingIntent: vi.fn(), cancelIntent: vi.fn(), status: vi.fn(), run: vi.fn(() => { throw new Error('bug') }) } })
    expect(await broken.ask({ engine: 'claude', cwd: '/w', creationId: CREATION })).toStrictEqual({ error: 'INTERNAL' })
    const frameless = setup({ toProject: vi.fn(async () => { throw new Error('no frame') }) })
    await frameless.ask({ engine: 'claude', cwd: '/w', creationId: CREATION })
    await vi.waitFor(() => expect(frameless.replies).toStrictEqual([{ error: 'INTERNAL' }]))
  })
})

describe('durable model request validation', () => {
  it('retains canonical DSH identity for old-name requests and existing v1 fingerprints', async () => {
    const { ask, deps, create, replies } = setup()
    vi.mocked(installedDsh).mockReturnValue({ id: 'acme/current', manifest: { kind: 'agent', formerly: ['acme/former'] } } as never)
    const input = { engine: 'claude', cwd: '/w', bypassPermission: false, permissionMode: null,
      grid: null, codexHome: null, dsh: 'acme/current', prompt: null, name: null, agent: null, resumeSessionId: null, takeOver: null }
    await deps.receipts.run(CREATION, creationFingerprint(input), async () => ({ state: 'created', agentId: 'new-agent' }))
    const payload = { engine: 'claude', cwd: '/w', dsh: 'acme/former', creationId: CREATION, bypassPermission: false }
    await ask(payload)
    await vi.waitFor(() => expect(replies.at(-1)).toMatchObject({ state: 'created' }))
    expect(create).not.toHaveBeenCalled()
    await ask({ ...payload, creationId: `${CREATION}-new` })
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(create).toHaveBeenCalledWith(input)
  })
  it('keeps fresh legacy installation refusals correctable with the same ID', async () => {
    const { ask, replies, deps } = setup()
    const payload = { engine: 'claude', cwd: '/w', dsh: 'acme/notes', creationId: CREATION }
    expect(await ask(payload)).toMatchObject({ error: 'INVALID_DSH' })
    expect(deps.receipts.status(CREATION)).toEqual({ state: 'missing' })
    vi.mocked(installedDsh).mockReturnValue({ id: 'acme/notes', manifest: { kind: 'agent' } } as never)
    await ask(payload)
    await vi.waitFor(() => expect(replies.at(-1)).toMatchObject({ state: 'created' }))
  })

  it('reports a current installation refusal after the model becomes available', async () => {
    const { ask, replies, create } = setup()
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'm', grid: 'fixture-grid' } })
    resolveNewAgentModel.mockResolvedValue({ networkId: 'resolved' } as never)
    await ask({ engine: 'claude', cwd: '/w', dsh: 'acme/notes', creationId: CREATION })
    await vi.waitFor(() => expect(replies.at(-1)).toMatchObject({ state: 'failed', failure: { code: 'INVALID_DSH' } }))
    expect(create).not.toHaveBeenCalled()
  })

  it('holds unfamiliar or incomplete saved intent without preparing a project or dispatching', async () => {
    const prepareCreate = vi.fn<NonNullable<LaunchRequestDeps['prepareCreate']>>()
    const { deps, requests, create } = setup({ prepareCreate })
    const records = [{ kind: 'future-kind' }, { kind: 'model-create-v1', local: true, input: {}, selection: {} },
      { kind: 'native-create-v1' }, { kind: 'native-create-v1', local: true, input: {}, label: 'harness-claude-fixture' },
      { kind: 'native-create-v1', local: true, input: { engine: 'claude', cwd: '' }, label: 'harness-claude-fixture', projectFolder: { source: 7 } }]
    const held = { service: 'models', detail: 'Waiting for the model.' }
    for (const [n, request] of records.entries()) {
      await deps.receipts.runIntent(`${CREATION}-${n}`, creationFingerprint(request), request, held, async () => null)
    }
    const retry = vi.spyOn(deps.receipts, 'runIntent')
    requests.open(); await requests.recover()
    await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(records.length))
    for (let n = 0; n < records.length; n++) expect(deps.receipts.status(`${CREATION}-${n}`)).toEqual({ state: 'pending', held })
    expect(resolveNewAgentModel).not.toHaveBeenCalled()
    expect(prepareNewFolder).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(prepareCreate).not.toHaveBeenCalled()
  })

  it('holds recovery while no local creator is available', async () => {
    const { deps, requests } = setup({}, { create: null })
    const request = { kind: 'model-create-v1', local: true, input: { engine: 'claude', cwd: '/w', grid: null }, selection: { grid: 'fixture-grid', model: 'm' } }
    const held = { service: 'models', detail: 'Waiting for the model.' }
    await deps.receipts.runIntent(CREATION, creationFingerprint(request), request, held, async () => null)
    const retry = vi.spyOn(deps.receipts, 'runIntent')
    requests.open(); await requests.recover()
    await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce())
    expect(deps.receipts.status(CREATION)).toEqual({ state: 'pending', held })
    expect(resolveNewAgentModel).not.toHaveBeenCalled()
  })

  it('rejects invalid cancellation IDs and reports storage uncertainty without acknowledging cancellation', async () => {
    const { deps, requests } = setup()
    const answer = vi.fn()
    await requests.cancelCreate({ creationId: '../invalid' }, { local: true }, answer)
    expect(answer).toHaveBeenLastCalledWith({ error: 'INVALID_CREATION_ID' })
    const cancel = vi.spyOn(deps.receipts, 'cancelIntent')
    cancel.mockImplementationOnce(() => { throw new AgentCreationReceiptError('CREATION_STORAGE_FAILED') })
    await requests.cancelCreate({ creationId: CREATION }, { local: true }, answer)
    expect(answer).toHaveBeenLastCalledWith({ error: 'CREATION_STORAGE_FAILED' })
    cancel.mockImplementationOnce(() => { throw new Error('unknown') })
    await requests.cancelCreate({ creationId: CREATION }, { local: true }, answer)
    expect(answer).toHaveBeenLastCalledWith({ error: 'INTERNAL' })
  })
})

describe('agent_create_status', () => {
  it('reports the model and effort flags saved by a completed native launch', async () => {
    const { status, deps } = setup()
    const request = { kind: 'native-create-v1', input: { launchModel: { model: 'opus', effort: 'high' } } }
    await deps.receipts.runIntent(CREATION, creationFingerprint(request), request,
      { service: 'launch', detail: 'Preparing.' }, async () => async () => ({ state: 'created', agentId: 'new-agent' }))
    expect(await status({ creationId: CREATION })).toStrictEqual({ creationId: CREATION, state: 'created', agent: { id: 'new-agent' },
      launchModel: { model: 'opus', effort: 'high' } })
  })

  it('names a launch by a valid creation id, and says what became of it', async () => {
    const { status, deps } = setup()
    expect(await status({ creationId: 'short' })).toStrictEqual({ error: 'INVALID_CREATION_ID' })
    expect(await status({ creationId: CREATION })).toStrictEqual({ creationId: CREATION, state: 'missing' })
    const outcome = (value: AgentCreationOutcome | { state: 'pending' }) => { vi.spyOn(deps.receipts, 'status').mockReturnValueOnce(value as never) }
    outcome({ state: 'created', agentId: 'forked', level: 'handoff', resumed: true })
    const created = await status({ creationId: CREATION })
    expect(created).toStrictEqual({ creationId: CREATION, state: 'created', agent: { id: 'forked' }, level: 'handoff', resumed: true })
    expect(Object.keys(created!)).toEqual(['creationId', 'state', 'agent', 'level', 'resumed'])
    outcome({ state: 'created', agentId: 'deleted-since' })
    expect(await status({ creationId: CREATION })).toStrictEqual({ creationId: CREATION, state: 'unavailable', createdAgentId: 'deleted-since' })
    outcome({ state: 'failed', error: 'ENGINE_MISSING', detail: 'claude is not installed', preparedFolder: '/projects/prepared' })
    expect(await status({ creationId: CREATION })).toStrictEqual({ creationId: CREATION, state: 'failed', preparedFolder: '/projects/prepared', failure: { code: 'ENGINE_MISSING', detail: 'claude is not installed' } })
    outcome({ state: 'unconfirmed' })
    expect(await status({ creationId: CREATION })).toStrictEqual({ creationId: CREATION, state: 'unconfirmed' })
  })

  it('says why a receipt could not be read', async () => {
    const storage = setup({ receipts: { has: vi.fn(() => false), creator: vi.fn(), createdLaunchModel: vi.fn(() => null), runIntent: vi.fn(), pendingIntents: vi.fn(), pendingIntent: vi.fn(), cancelIntent: vi.fn(), run: vi.fn(), status: vi.fn(() => { throw new AgentCreationReceiptError('CREATION_STORAGE_FAILED') }) } })
    expect(await storage.status({ creationId: CREATION })).toStrictEqual({ error: 'CREATION_STORAGE_FAILED' })
    const broken = setup({ receipts: { has: vi.fn(() => false), creator: vi.fn(), createdLaunchModel: vi.fn(() => null), runIntent: vi.fn(), pendingIntents: vi.fn(), pendingIntent: vi.fn(), cancelIntent: vi.fn(), run: vi.fn(), status: vi.fn(() => { throw new Error('bug') }) } })
    expect(await broken.status({ creationId: CREATION })).toStrictEqual({ error: 'INTERNAL' })
  })

  it('tells the host why when the status read fails on a permissions problem (task #3861)', async () => {
    const detail = 'The creation folder ~/.harness/cli/data/agent-creations is not usable by this account (permissions).'
    const storage = setup({ receipts: { has: vi.fn(() => false), creator: vi.fn(), createdLaunchModel: vi.fn(() => null), runIntent: vi.fn(), pendingIntents: vi.fn(), pendingIntent: vi.fn(), cancelIntent: vi.fn(), run: vi.fn(), status: vi.fn(() => { throw new AgentCreationReceiptError('CREATION_STORAGE_FAILED', detail) }) } })
    expect(await storage.status({ creationId: CREATION })).toStrictEqual({ error: 'CREATION_STORAGE_FAILED', detail })
  })
})

describe('agent_resume and agent_restart', () => {
  it('relaunch the agent named, resume taking a permission mode, and answer with its frame and whether it resumed', async () => {
    const { relaunch, resume, restart } = setup()
    expect(await relaunch('agent_restart', { agentId: 'a1' })).toStrictEqual({ agent: { id: 'a1' }, resumed: false })
    expect(await relaunch('agent_resume', { agentId: 'a1' })).toStrictEqual({ agent: { id: 'a1' }, resumed: true })
    expect(await relaunch('agent_resume', { agentId: 'a1', permissionMode: 'plan' })).toMatchObject({ resumed: true })
    expect(restart).toHaveBeenCalledWith('a1')
    expect(vi.mocked(resume!).mock.calls).toEqual([['a1'], ['a1', 'plan']])
  })

  // Backend #3872: no agent is Team-written now; a saved mode never holds a resume to it.
  it('resume an agent in the mode asked for, whatever mode it saved', async () => {
    const run = setup({ byAgent: (id: string) => id === 'written' ? { ...session('written'), permissionMode: 'teamWritten' } : undefined })
    expect(await run.relaunch('agent_resume', { agentId: 'written', permissionMode: 'full' })).toMatchObject({ resumed: true })
  })

  it('refuse a request with no agent, on a machine that cannot relaunch, and a permission mode a restart has no use for', async () => {
    const { relaunch, restart } = setup()
    expect(await relaunch('agent_restart', {})).toStrictEqual({ error: 'MISSING_AGENT_ID' })
    expect(await setup({}, { restart: null }).relaunch('agent_restart', { agentId: 'a1' })).toStrictEqual({ error: 'UNSUPPORTED_ON_REMOTE' })
    expect(await setup({}, { resume: null }).relaunch('agent_resume', { agentId: 'a1' })).toStrictEqual({ error: 'UNSUPPORTED_ON_REMOTE' })
    for (const [type, permissionMode] of [['agent_restart', 'auto'], ['agent_resume', 7], ['agent_resume', 'allow']] as const) {
      expect(await relaunch(type, { agentId: 'a1', permissionMode })).toStrictEqual({ error: 'INVALID_PERMISSION_MODE' })
    }
    expect(restart).not.toHaveBeenCalled()
  })

  it('pass a refusal on with its cause when it has one', async () => {
    const failed = setup({}, { restart: vi.fn(async () => ({ ok: false as const, error: 'RESTART_FAILED', detail: 'claude did not come back up' })) })
    expect(await failed.relaunch('agent_restart', { agentId: 'a1' })).toStrictEqual({ error: 'RESTART_FAILED', detail: 'claude did not come back up' })
    const bare = setup({}, { restart: vi.fn(async () => ({ ok: false as const, error: 'AGENT_NOT_FOUND' })) })
    expect(await bare.relaunch('agent_restart', { agentId: 'a1' })).toStrictEqual({ error: 'AGENT_NOT_FOUND' })
  })

  // Which check refused a resume's history (lib/resumeAgentService.ts) reaches the reply, so its counter can name it.
  it('pass a refusal\'s reason on, directly and through a receipt', async () => {
    const refused = { ok: false as const, error: 'RESUME_PREPARATION_FAILED', reason: 'invalid_json', detail: 'Could not prepare the saved conversation.' }
    const direct = setup({}, { resume: vi.fn(async () => refused) })
    expect(await direct.relaunch('agent_resume', { agentId: 'a1' })).toStrictEqual({ error: 'RESUME_PREPARATION_FAILED', reason: 'invalid_json', detail: 'Could not prepare the saved conversation.' })
    const kept = setup({}, { resume: vi.fn(async () => refused) })
    await kept.relaunch('agent_resume', { agentId: 'a1', creationId: CREATION })
    await vi.waitFor(() => expect(kept.replies).toStrictEqual([{ creationId: CREATION, state: 'failed',
      failure: { code: 'RESUME_PREPARATION_FAILED', reason: 'invalid_json', detail: 'Could not prepare the saved conversation.' } }]))
  })

  it('keep a receipt: one relaunch per creation id, an unobserved one unconfirmed, a refusal failed and cut short', async () => {
    const { relaunch, replies, resume } = setup()
    await relaunch('agent_resume', { agentId: 'a1', creationId: CREATION, permissionMode: 'auto' })
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    expect(replies[0]).toStrictEqual({ creationId: CREATION, state: 'created', agent: { id: 'a1' }, resumed: true })
    await relaunch('agent_resume', { agentId: 'a1', creationId: CREATION, permissionMode: 'ask' })
    expect(replies.at(-1)).toStrictEqual({ error: 'CREATION_CONFLICT' })
    expect(resume).toHaveBeenCalledOnce()
    expect(await relaunch('agent_restart', { agentId: 'a1', creationId: 'short' })).toStrictEqual({ error: 'INVALID_CREATION_ID' })
    for (const [error, state] of [['RESTART_FAILED', 'unconfirmed'], ['RESUME_UNCONFIRMED', 'unconfirmed'], ['AGENT_BUSY', 'failed']] as const) {
      const run = setup({}, { restart: vi.fn(async () => ({ ok: false as const, error, detail: 'd'.repeat(3000) })) })
      await run.relaunch('agent_restart', { agentId: 'a1', creationId: CREATION })
      await vi.waitFor(() => expect(run.replies).toHaveLength(1))
      expect(run.replies[0].state).toBe(state)
      if (state === 'failed') expect(run.replies[0].failure).toStrictEqual({ code: 'AGENT_BUSY', detail: 'd'.repeat(2000) })
    }
    const bare = setup({}, { restart: vi.fn(async () => ({ ok: false as const, error: 'AGENT_BUSY' })) })
    await bare.relaunch('agent_restart', { agentId: 'a1', creationId: CREATION })
    await vi.waitFor(() => expect(bare.replies).toStrictEqual([{ creationId: CREATION, state: 'failed', failure: { code: 'AGENT_BUSY' } }]))
  })

  it('say why a receipt could not be kept, and INTERNAL when the answer cannot be put together', async () => {
    const storage = setup({ receipts: { has: vi.fn(() => false), creator: vi.fn(), createdLaunchModel: vi.fn(() => null), runIntent: vi.fn(), pendingIntents: vi.fn(), pendingIntent: vi.fn(), cancelIntent: vi.fn(), status: vi.fn(), run: vi.fn(() => { throw new AgentCreationReceiptError('CREATION_STORAGE_FAILED') }) } })
    expect(await storage.relaunch('agent_restart', { agentId: 'a1', creationId: CREATION })).toStrictEqual({ error: 'CREATION_STORAGE_FAILED' })
    const broken = setup({ receipts: { has: vi.fn(() => false), creator: vi.fn(), createdLaunchModel: vi.fn(() => null), runIntent: vi.fn(), pendingIntents: vi.fn(), pendingIntent: vi.fn(), cancelIntent: vi.fn(), status: vi.fn(), run: vi.fn(() => { throw new Error('bug') }) } })
    expect(await broken.relaunch('agent_restart', { agentId: 'a1', creationId: CREATION })).toStrictEqual({ error: 'INTERNAL' })
    const frameless = setup({ toProject: vi.fn(async () => { throw new Error('no frame') }) })
    await frameless.relaunch('agent_restart', { agentId: 'a1', creationId: CREATION })
    await vi.waitFor(() => expect(frameless.replies).toStrictEqual([{ error: 'INTERNAL' }]))
  })
})

describe('agent_restart with a home', () => {
  const SIZE = 4_096
  const into = (over: Record<string, unknown> = {}) => ({ agentId: 'a1', home: '/homes/b', sessionId: 'a1-session', transcriptBytes: SIZE, ...over })
  const ask = { home: '/homes/b', sessionId: 'a1-session', transcriptBytes: SIZE }
  const TOOL = { ownerApp: false }, OWN_APP = { ownerApp: true }
  type Ends = Awaited<ReturnType<RestartAgent>>
  /** An agent of [engine], every home listed unless [over] says otherwise, and a restart that ends as [ends]. */
  const asked = (engine: 'claude' | 'codex' | 'pi' = 'claude', ends: Ends = { ok: true, session: session('a1', { engine }), resumed: true }, over: Partial<LaunchRequestDeps> = {}) => {
    const restart = vi.fn<RestartAgent>(async () => ends)
    const directory = join(dir, `receipts-home-${++stores}`)
    const run = setup({ byAgent: (id) => id === 'a1' ? session('a1', { engine }) : undefined, receipts: new AgentCreationReceipts(directory),
      listedHomeOr: vi.fn((_engine: string, home: string) => home), ...over }, { restart })
    /** What `agent_create_status` answers in a core started since. */
    const afterARestart = () => setup({ ...run.deps, receipts: new AgentCreationReceipts(directory) }).status({ creationId: CREATION })
    /** The same ask named with a creation id, answered. */
    const named = async (payload = into(), asker = OWN_APP) => {
      const before = run.replies.length
      await run.relaunch('agent_restart', { ...payload, creationId: CREATION }, asker)
      await vi.waitFor(() => expect(run.replies.length).toBeGreaterThan(before))
      return run.replies.at(-1)
    }
    return { ...run, restart, named, afterARestart }
  }

  it('hands the home and the conversation that was copied to the restart, and answers with the frame it runs under', async () => {
    const run = asked()
    expect(await run.relaunch('agent_restart', into())).toStrictEqual({ agent: { id: 'a1' }, resumed: true })
    await run.relaunch('agent_restart', into({ home: null, transcriptBytes: 0, endBackground: 2 }))
    expect(run.restart.mock.calls).toStrictEqual([['a1', undefined, ask], ['a1', undefined, { home: null, sessionId: 'a1-session', transcriptBytes: 0, endBackground: 2 }]])
  })

  it.each<[string, string, Record<string, unknown>]>([
    ['one that is no absolute path', 'agent_restart', { home: 'homes/b' }], ['one that is no text', 'agent_restart', { home: 7 }],
    ['one with no conversation', 'agent_restart', { sessionId: undefined }], ['one with no size', 'agent_restart', { transcriptBytes: undefined }],
    ['a word for yes', 'agent_restart', { endBackground: 'yes' }], ['one beside launch flags', 'agent_restart', { launchArgs: '--chrome' }],
    ['one on a resume', 'agent_resume', {}], ['the default on a resume', 'agent_resume', { home: null }],
  ])('refuses %s with INVALID_HOME, restarting nothing', async (_what, type, over) => {
    const run = asked()
    for (const creationId of [undefined, CREATION]) {
      for (const asker of [OWN_APP, TOOL]) {
        expect(await run.relaunch(type, into({ ...over, ...(creationId ? { creationId } : {}) }), asker)).toStrictEqual({ error: 'INVALID_HOME', detail: expect.any(String) })
      }
    }
    expect(run.restart).not.toHaveBeenCalled()
    expect(run.resume).not.toHaveBeenCalled()
    // The id stays free for the ask sent again as it should be.
    expect(await run.status({ creationId: CREATION })).toStrictEqual({ creationId: CREATION, state: 'missing' })
  })

  describe('that this machine does not list', () => {
    const refused = { error: 'INVALID_HOME', detail: 'home is not a profile of this machine' }
    const unlisted = { listedHomeOr: () => null }

    it.each([['claude', TOOL], ['codex', TOOL], ['claude', OWN_APP]] as const)('refuses it for %s from %o, and nothing is closed', async (engine, asker) => {
      const run = asked(engine, undefined, unlisted)
      expect(await run.relaunch('agent_restart', into(), asker)).toStrictEqual(refused)
      expect(await run.relaunch('agent_restart', into({ creationId: CREATION }), asker)).toStrictEqual(refused)
      expect(run.restart).not.toHaveBeenCalled()
      expect(await run.status({ creationId: CREATION })).toStrictEqual({ creationId: CREATION, state: 'missing' })
    })

    it('lists no Codex home for a tool where there is no list', async () => {
      expect(await asked('codex', undefined, { listedHomeOr: undefined }).relaunch('agent_restart', into(), TOOL)).toStrictEqual(refused)
    })

    it('takes any absolute folder for Codex from the owner\'s app, as a create does', async () => {
      const run = asked('codex', undefined, unlisted)
      expect(await run.relaunch('agent_restart', into(), OWN_APP)).toMatchObject({ resumed: true })
    })

    it.each(['claude', 'codex'] as const)('takes the machine\'s default for %s from anyone, which needs no list', async (engine) => {
      const run = asked(engine, undefined, unlisted)
      expect(await run.relaunch('agent_restart', into({ home: null }), TOOL)).toMatchObject({ resumed: true })
      expect(folderNotAnswering).not.toHaveBeenCalled()
    })

    it('leaves an engine with no list to the restart, which takes none but Claude Code and Codex', async () => {
      const run = asked('pi', { ok: false, error: 'HOME_UNSUPPORTED' }, unlisted)
      expect(await run.relaunch('agent_restart', into(), TOOL)).toStrictEqual({ error: 'HOME_UNSUPPORTED' })
    })
  })

  // The link a tool names can be pointed elsewhere by the time it is launched, and at every resume after that.
  it('launches a tool\'s Codex home as the folder its check found, not as the link it was named by', async () => {
    const run = asked('codex', undefined, { listedHomeOr: (_engine, home) => home === '/homes/link' ? '/homes/b' : null })
    await run.relaunch('agent_restart', into({ home: '/homes/link' }), TOOL)
    await run.named(into({ home: '/homes/link' }), TOOL)
    expect(run.restart.mock.calls).toStrictEqual([['a1', undefined, ask], ['a1', undefined, ask]])
  })

  it('launches a home the owner\'s app or Claude Code\'s list names by its own text', async () => {
    for (const [engine, asker] of [['codex', OWN_APP], ['claude', TOOL], ['claude', OWN_APP]] as const) {
      const run = asked(engine, undefined, { listedHomeOr: (each, home) => each === 'codex' ? '/homes/b' : home })
      await run.relaunch('agent_restart', into({ home: '/homes/link' }), asker)
      expect(run.restart.mock.calls).toStrictEqual([['a1', undefined, { ...ask, home: '/homes/link' }]])
    }
  })

  it.each(['claude', 'codex'] as const)('asks the list of %s alone, for a tool', async (engine) => {
    const run = asked(engine)
    expect(await run.relaunch('agent_restart', into(), TOOL)).toMatchObject({ resumed: true })
    expect(run.deps.listedHomeOr).toHaveBeenCalledExactlyOnceWith(engine, '/homes/b')
  })

  // The look at a list is synchronous: on a drive whose computer does not answer it held the core for 43 s on Windows.
  it.each([['claude', TOOL], ['codex', TOOL], ['claude', OWN_APP]] as const)('refuses one on a computer that does not answer before the list of %s is asked', async (engine, asker) => {
    const run = asked(engine)
    vi.mocked(folderNotAnswering).mockResolvedValueOnce({ ok: false, error: 'CWD_NOT_FOUND', detail: 'not answering' })
    expect(await run.relaunch('agent_restart', into(), asker)).toStrictEqual({ error: 'INVALID_HOME', detail: 'The computer this home is on does not answer. Nothing was stopped.' })
    expect(folderNotAnswering).toHaveBeenCalledExactlyOnceWith('/homes/b')
    expect(run.deps.listedHomeOr).not.toHaveBeenCalled()
    expect(run.restart).not.toHaveBeenCalled()
  })

  it('refuses an agent it does not know', async () => {
    const run = asked()
    expect(await run.relaunch('agent_restart', into({ agentId: 'gone' }))).toStrictEqual({ error: 'AGENT_NOT_FOUND' })
    expect(run.restart).not.toHaveBeenCalled()
  })

  // Nothing is closed by any of these.
  it.each<[string, string?]>([
    ['INVALID_HOME'], ['HOME_UNSUPPORTED'], ['CONVERSATION_NOT_COPIED'], ['AGENT_CHANGED'], ['AGENT_BUSY'], ['NATIVE_LAUNCH_HELD'], ['GUEST_NOT_ALLOWED'],
    ...['working', 'needs_input', 'draft', 'unknown', 'background', 'used'].map((reason): [string, string] => ['SESSION_NOT_IDLE', reason]),
  ])('passes the refusal %s on, with its reason %s, directly and through a receipt', async (error, reason) => {
    const because = reason ? { reason } : {}, run = asked('claude', { ok: false, error, detail: 'Nothing was stopped.', ...because })
    expect(await run.relaunch('agent_restart', into())).toStrictEqual({ error, ...because, detail: 'Nothing was stopped.' })
    const kept = { creationId: CREATION, state: 'failed', failure: { code: error, ...because, detail: 'Nothing was stopped.' } }
    expect(await run.named()).toStrictEqual(kept)
    expect(await run.status({ creationId: CREATION })).toStrictEqual(kept)
  })

  it.each<[string, Ends, Record<string, unknown>, Record<string, unknown>]>([
    ['the new home runs', { ok: true, session: session('a1'), resumed: true }, { agent: { id: 'a1' }, resumed: true }, { state: 'created', agent: { id: 'a1' }, resumed: true }],
    ['the old home runs', { ok: false, error: 'RESTART_FAILED', reason: 'old_home' }, { error: 'RESTART_FAILED', reason: 'old_home' },
      { state: 'failed', failure: { code: 'RESTART_FAILED', reason: 'old_home' } }],
    ['none runs', { ok: false, error: 'RESTART_FAILED', reason: 'none' }, { error: 'RESTART_FAILED', reason: 'none' }, { state: 'unconfirmed', reason: 'none' }],
    ['it is not known', { ok: false, error: 'RESTART_FAILED' }, { error: 'RESTART_FAILED' }, { state: 'unconfirmed' }],
  ])('says which home runs after the stop: %s', async (_what, ends, direct, kept) => {
    const run = asked('claude', ends)
    expect(await run.relaunch('agent_restart', into())).toStrictEqual(direct)
    expect(await run.named()).toStrictEqual({ creationId: CREATION, ...kept })
    expect(await run.status({ creationId: CREATION })).toStrictEqual({ creationId: CREATION, ...kept })
    expect(await run.afterARestart()).toStrictEqual({ creationId: CREATION, ...kept })
  })

  it('is one restart and one end for one creation id, however often it is sent, and refuses the id for any other ask', async () => {
    let finish!: () => void
    const run = asked()
    run.restart.mockImplementation(() => new Promise((done) => { finish = () => done({ ok: true, session: session('a1'), resumed: true }) }))
    const sent = [run.relaunch('agent_restart', into({ creationId: CREATION })), run.relaunch('agent_restart', into({ creationId: CREATION }))]
    await vi.waitFor(() => expect(run.restart).toHaveBeenCalledOnce())
    expect(await run.status({ creationId: CREATION })).toStrictEqual({ creationId: CREATION, state: 'pending' })
    // The core that stops here leaves the receipt so: the agent's own row then says its home.
    expect(await run.afterARestart()).toStrictEqual({ creationId: CREATION, state: 'unconfirmed' })
    finish()
    await Promise.all(sent)
    await vi.waitFor(() => expect(run.replies).toHaveLength(3))
    const created = { creationId: CREATION, state: 'created', agent: { id: 'a1' }, resumed: true }
    expect(run.replies.slice(1)).toStrictEqual([created, created])
    expect(await run.named()).toStrictEqual(created)
    for (const over of [{ home: '/homes/c' }, { home: null }, { sessionId: 'another' }, { transcriptBytes: SIZE + 1 }, { endBackground: 2 }, { home: undefined }]) {
      expect(await run.named(into(over)), JSON.stringify(over)).toStrictEqual({ error: 'CREATION_CONFLICT' })
    }
    expect(run.restart).toHaveBeenCalledOnce()
  })

  it('still answers the same id once neither home brought the agent back and it is among the stopped', async () => {
    const rows = { live: session('a1') as RegisteredSession | undefined }
    const run = asked('claude', undefined, { byAgent: () => rows.live, stoppedAgent: () => rows.live ? undefined : session('a1') })
    run.restart.mockImplementation(async () => { rows.live = undefined; return { ok: false, error: 'RESTART_FAILED', reason: 'none' } })
    const none = { creationId: CREATION, state: 'unconfirmed', reason: 'none' }
    expect([await run.named(), await run.named()]).toStrictEqual([none, none])
    expect(run.restart).toHaveBeenCalledOnce()
  })
})

// Recorded before a restart could name a home. A receipt a person's daemon holds is found by this hash alone.
describe('a relaunch that names no home', () => {
  it.each<[string, Record<string, unknown>, unknown[], string]>([
    ['agent_restart', {}, ['a1'], '43db1077197d0874f9410f7ccab42284f34fca350e1a3e1962ef35831c2e175d'],
    ['agent_restart', { launchArgs: '--chrome' }, ['a1', ['--chrome']], '96f33bc0634f0cc43050ef1f311a85930fc38f7d6df0edf0a521bc1409a98115'],
    ['agent_resume', {}, ['a1'], '795e545b46c23fd8e3e0b98a85fb1f77cef6ad460b140992f3c4325ffc968d05'],
    ['agent_resume', { launchArgs: '--chrome', permissionMode: 'plan' }, ['a1', 'plan', ['--chrome']], '44b9c37402a26c2784fad818f08f299320af91caf18fb80e3114e62754c5ebde'],
  ])('is asked and fingerprinted as it was: %s %j', async (type, over, called, fingerprint) => {
    // The other fields mean nothing without a home.
    for (const extra of [{}, { sessionId: 'a1-session', transcriptBytes: 7, endBackground: 2 }]) {
      const run = setup({ listedHomeOr: vi.fn(() => null) }), kept = vi.spyOn(run.deps.receipts, 'run')
      await run.relaunch(type, { agentId: 'a1', creationId: CREATION, ...over, ...extra })
      await vi.waitFor(() => expect(run.replies).toHaveLength(1))
      expect(kept.mock.calls.map(([id, hash]) => [id, hash])).toStrictEqual([[CREATION, fingerprint]])
      expect(vi.mocked((type === 'agent_resume' ? run.resume : run.restart)!).mock.calls).toStrictEqual([called])
      expect(run.deps.listedHomeOr).not.toHaveBeenCalled()
      expect(folderNotAnswering).not.toHaveBeenCalled()
    }
  })
})

describe('agent_restart with launchArgs', () => {
  /** A record the launch itself writes, as a real restart does once the engine is back: the daemon saves on success. */
  const records = (flags?: string[]) => {
    const row = { ...session('a1'), ...(flags ? { launchArgs: flags } : {}) }
    return { row, byAgent: (id: string) => id === 'a1' ? row : undefined }
  }

  it('hands the parsed words to the restart, saving nothing itself, and echoes what the record then holds, directly and through a receipt', async () => {
    const store = records()
    const restart = vi.fn(async (_id: string, words?: string[]) => { store.row.launchArgs = words; return { ok: true as const, session: store.row, resumed: false } })
    const run = setup({ byAgent: store.byAgent }, { restart })
    expect(await run.relaunch('agent_restart', { agentId: 'a1', launchArgs: '--chrome' })).toStrictEqual({ agent: { id: 'a1' }, resumed: false, launchArgs: ['--chrome'] })
    expect(restart).toHaveBeenCalledWith('a1', ['--chrome'])
    run.replies.length = 0
    await run.relaunch('agent_restart', { agentId: 'a1', launchArgs: '--chrome', creationId: CREATION })
    await vi.waitFor(() => expect(run.replies).toHaveLength(1))
    expect(run.replies[0]).toMatchObject({ creationId: CREATION, state: 'created', launchArgs: ['--chrome'] })
    // The same receipt asked again does not restart a second time.
    await run.relaunch('agent_restart', { agentId: 'a1', launchArgs: '--chrome', creationId: CREATION })
    expect(run.replies.at(-1)).toMatchObject({ launchArgs: ['--chrome'] })
    expect(restart).toHaveBeenCalledTimes(2)
  })

  it('clears with an empty string and echoes an empty list', async () => {
    const store = records(['--old'])
    const restart = vi.fn(async (_id: string, words?: string[]) => { store.row.launchArgs = words?.length ? words : undefined; return { ok: true as const, session: store.row, resumed: false } })
    const run = setup({ byAgent: store.byAgent }, { restart })
    expect(await run.relaunch('agent_restart', { agentId: 'a1', launchArgs: '' })).toMatchObject({ launchArgs: [] })
    expect(restart).toHaveBeenCalledWith('a1', [])
  })

  it('refuses a flag Harness sets, a non-string, an unknown agent and a non-owner, restarting nothing', async () => {
    const run = setup({ byAgent: (id: string) => id === 'a1' ? session('a1') : undefined })
    expect(await run.relaunch('agent_restart', { agentId: 'a1', launchArgs: '--model x' }))
      .toStrictEqual({ error: 'INVALID_LAUNCH_ARGS', detail: '--model is set by Harness and can\'t be added here.' })
    expect(await run.relaunch('agent_restart', { agentId: 'a1', launchArgs: 5 })).toMatchObject({ error: 'INVALID_LAUNCH_ARGS' })
    expect(await run.relaunch('agent_restart', { agentId: 'gone', launchArgs: '--chrome' })).toStrictEqual({ error: 'AGENT_NOT_FOUND' })
    expect(run.restart).not.toHaveBeenCalled()
  })

  // The words are run by the engine as the owner: a device (dial, Pro), an agent's own CLI and a guest may not set them.
  it('takes them only from the owner\'s own app, whichever way the others ask', async () => {
    const run = setup()
    for (const type of ['agent_restart', 'agent_resume']) {
      expect(await run.relaunch(type, { agentId: 'a1', launchArgs: '--chrome' }, { ownerApp: false }))
        .toStrictEqual({ error: 'INVALID_LAUNCH_ARGS', detail: 'Only its owner can change launch flags, in Tim.' })
      expect(await run.relaunch(type, { agentId: 'a1', launchArgs: '--chrome', creationId: CREATION }, { ownerApp: false })).toMatchObject({ error: 'INVALID_LAUNCH_ARGS' })
    }
    expect(run.restart).not.toHaveBeenCalled()
    expect(run.resume).not.toHaveBeenCalled()
    // The same asker still restarts and resumes without them.
    expect(await run.relaunch('agent_restart', { agentId: 'a1' }, { ownerApp: false })).toMatchObject({ resumed: false })
    expect(await run.relaunch('agent_restart', { agentId: 'a1', launchArgs: '--chrome' })).toMatchObject({ resumed: false })
    expect(run.restart).toHaveBeenCalledTimes(2)
  })

  it('takes them on a resume too, validated, handed over and fingerprinted, with a permission mode beside them', async () => {
    const store = records()
    const resume = vi.fn(async (_id: string, _mode?: string, words?: string[]) => { store.row.launchArgs = words; return { ok: true as const, session: store.row, resumed: true } })
    const run = setup({ byAgent: store.byAgent }, { resume })
    expect(await run.relaunch('agent_resume', { agentId: 'a1', launchArgs: '--chrome' })).toStrictEqual({ agent: { id: 'a1' }, resumed: true, launchArgs: ['--chrome'] })
    expect(resume).toHaveBeenLastCalledWith('a1', undefined, ['--chrome'])
    await run.relaunch('agent_resume', { agentId: 'a1', launchArgs: '--chrome', permissionMode: 'plan' })
    expect(resume).toHaveBeenLastCalledWith('a1', 'plan', ['--chrome'])
    expect(await run.relaunch('agent_resume', { agentId: 'a1', launchArgs: '--model x' })).toMatchObject({ error: 'INVALID_LAUNCH_ARGS' })
    run.replies.length = 0
    await run.relaunch('agent_resume', { agentId: 'a1', launchArgs: '--chrome', creationId: CREATION })
    await vi.waitFor(() => expect(run.replies).toHaveLength(1))
    await run.relaunch('agent_resume', { agentId: 'a1', launchArgs: '--other', creationId: CREATION })
    expect(run.replies.at(-1)).toStrictEqual({ error: 'CREATION_CONFLICT' })
  })

  // A harness a bad flag left stopped lives in the stopped-agents store, not the registry (resumeAgentService.ts).
  it('resumes a stopped agent with them: its engine is read from the stopped store', async () => {
    const stopped = { ...session('a1'), engine: 'codex' as const }
    const resume = vi.fn(async () => ({ ok: true as const, session: stopped, resumed: true }))
    const run = setup({ byAgent: () => undefined, stoppedAgent: (id) => id === 'a1' ? stopped : undefined }, { resume })
    // Codex's own -c is the owner's to use; a key Harness sets is not, and the engine is the stopped row's.
    expect(await run.relaunch('agent_resume', { agentId: 'a1', launchArgs: '-c model=x' })).toMatchObject({ error: 'INVALID_LAUNCH_ARGS' })
    expect(await run.relaunch('agent_resume', { agentId: 'a1', launchArgs: '-c model_reasoning_effort=high' })).toMatchObject({ resumed: true })
    expect(resume).toHaveBeenCalledExactlyOnceWith('a1', undefined, ['-c', 'model_reasoning_effort=high'])
    expect(await run.relaunch('agent_resume', { agentId: 'nowhere', launchArgs: '--chrome' })).toStrictEqual({ error: 'AGENT_NOT_FOUND' })
  })

  // Nothing is saved here: the launch saves on success. A refusal, a missing process or an engine that does not start
  // carries no echo, because there is nothing new on the record to report.
  it('echoes nothing on a failed reply, directly or through a receipt, whatever the failure', async () => {
    for (const error of ['AGENT_BUSY', 'NO_ACTIVE_PROCESS', 'RESTART_FAILED', 'RESUME_UNCONFIRMED']) {
      for (const creationId of [undefined, CREATION]) {
        const run = setup({}, { restart: vi.fn(async () => ({ ok: false as const, error })) })
        await run.relaunch('agent_restart', { agentId: 'a1', launchArgs: '--chrome', ...(creationId ? { creationId } : {}) })
        await vi.waitFor(() => expect(run.replies).toHaveLength(1))
        expect(run.replies[0], `${error} ${creationId}`).not.toHaveProperty('launchArgs')
        expect(run.replies[0]).not.toHaveProperty('agent')
      }
    }
  })

  it('treats the same receipt with different flags as a different request', async () => {
    const run = setup()
    await run.relaunch('agent_restart', { agentId: 'a1', launchArgs: '--chrome', creationId: CREATION })
    await vi.waitFor(() => expect(run.replies).toHaveLength(1))
    await run.relaunch('agent_restart', { agentId: 'a1', launchArgs: '--other', creationId: CREATION })
    expect(run.replies.at(-1)).toStrictEqual({ error: 'CREATION_CONFLICT' })
    expect(run.restart).toHaveBeenCalledOnce()
  })
})

describe('agent_fork', () => {
  it('forks the agent named, with a name and a first message when given, and answers with the new one\'s frame and what it got', async () => {
    const { forkAsk, fork } = setup()
    expect(await forkAsk({ agentId: 'a1', name: `  ${'n'.repeat(130)}  `, prompt: 'carry on' })).toStrictEqual({ agent: { id: 'forked' }, level: 'native' })
    expect(fork).toHaveBeenCalledWith({ agentId: 'a1', name: 'n'.repeat(120), prompt: 'carry on' })
    await forkAsk({ agentId: 'a1', name: '  ', prompt: '   ' })
    await forkAsk({ agentId: 'a1', prompt: null })
    expect(vi.mocked(fork!).mock.calls.slice(1).map(([input]) => input)).toEqual([{ agentId: 'a1', name: null, prompt: null }, { agentId: 'a1', name: null, prompt: null }])
  })

  it('refuses a request with no agent, on a machine that cannot fork, and a first message that is not text or too long', async () => {
    const { forkAsk, fork } = setup()
    expect(await forkAsk({})).toStrictEqual({ error: 'MISSING_AGENT_ID' })
    expect(await setup({}, { fork: null }).forkAsk({ agentId: 'a1' })).toStrictEqual({ error: 'UNSUPPORTED_ON_REMOTE' })
    expect(await forkAsk({ agentId: 'a1', prompt: 7 })).toStrictEqual({ error: 'INVALID_PROMPT' })
    expect(await forkAsk({ agentId: 'a1', prompt: 'x'.repeat(MAX_FIRST_PROMPT_CHARS + 1) })).toStrictEqual({ error: 'PROMPT_TOO_LONG' })
    expect(await forkAsk({ agentId: 'a1', creationId: 'short' })).toStrictEqual({ error: 'INVALID_CREATION_ID' })
    expect(fork).not.toHaveBeenCalled()
  })

  it('passes a refusal on with its cause when it has one', async () => {
    const failed = setup({}, { fork: vi.fn(async () => ({ ok: false as const, error: 'SPAWN_FAILED', detail: 'tmux: no server' })) })
    expect(await failed.forkAsk({ agentId: 'a1' })).toStrictEqual({ error: 'SPAWN_FAILED', detail: 'tmux: no server' })
    const bare = setup({}, { fork: vi.fn(async () => ({ ok: false as const, error: 'NOT_FORKABLE' })) })
    expect(await bare.forkAsk({ agentId: 'a1' })).toStrictEqual({ error: 'NOT_FORKABLE' })
  })

  it('keeps both reply shapes for a fork and its refusal, with one fork per creation id', async () => {
    const request = { agentId: 'a1' }
    expect(await setup().forkAsk(request)).toStrictEqual({ agent: { id: 'forked' }, level: 'native' })
    const { forkAsk, replies, fork } = setup()
    await forkAsk({ ...request, creationId: CREATION })
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    expect(replies[0]).toStrictEqual({ creationId: CREATION, state: 'created', agent: { id: 'forked' }, level: 'native' })
    await forkAsk({ ...request, creationId: CREATION })
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(replies[1]).toStrictEqual(replies[0])
    expect(fork).toHaveBeenCalledOnce()
    const refused = setup({}, { fork: vi.fn(async () => ({ ok: false as const, error: 'NOT_FORKABLE', detail: 'The source has no conversation.' })) })
    expect(await refused.forkAsk(request)).toStrictEqual({ error: 'NOT_FORKABLE', detail: 'The source has no conversation.' })
    await refused.forkAsk({ ...request, creationId: CREATION })
    await vi.waitFor(() => expect(refused.replies).toHaveLength(2))
    expect(refused.replies[1]).toStrictEqual({ creationId: CREATION, state: 'failed', failure: { code: 'NOT_FORKABLE', detail: 'The source has no conversation.' } })
    for (const [error, state] of [['SPAWN_FAILED', 'unconfirmed'], ['REGISTRATION_FAILED', 'unconfirmed'], ['NOT_FORKABLE', 'failed']] as const) {
      const run = setup({}, { fork: vi.fn(async () => ({ ok: false as const, error, detail: 'd'.repeat(3000) })) })
      await run.forkAsk({ agentId: 'a1', creationId: CREATION })
      await vi.waitFor(() => expect(run.replies).toHaveLength(1))
      expect(run.replies[0].state).toBe(state)
      if (state === 'failed') expect(run.replies[0].failure).toStrictEqual({ code: 'NOT_FORKABLE', detail: 'd'.repeat(2000) })
    }
    const bare = setup({}, { fork: vi.fn(async () => ({ ok: false as const, error: 'NOT_FORKABLE' })) })
    await bare.forkAsk({ agentId: 'a1', creationId: CREATION })
    await vi.waitFor(() => expect(bare.replies).toStrictEqual([{ creationId: CREATION, state: 'failed', failure: { code: 'NOT_FORKABLE' } }]))
  })

  it('keeps a fork\'s first task on its receipt and names the receipt to the fork', async () => {
    // The fork's receipt is where a launch the guard held reads its first task back; the row names that receipt.
    const forkOf = async (payload: Record<string, unknown>) => {
      const run = setup()
      const receiptRun = vi.spyOn(run.deps.receipts, 'run')
      await run.forkAsk(payload)
      if (payload.creationId) await vi.waitFor(() => expect(run.replies).toHaveLength(1))
      return { run: receiptRun.mock.calls, fork: vi.mocked(run.fork!).mock.calls.map(([input]) => input) }
    }
    const tasked = await forkOf({ agentId: 'a1', name: 'second', prompt: 'carry on', creationId: CREATION })
    expect(tasked.run).toStrictEqual([[CREATION, creationFingerprint({ operation: 'fork', agentId: 'a1', name: 'second', prompt: 'carry on' }),
      expect.any(Function), undefined, 'carry on']])
    expect(tasked.fork).toStrictEqual([{ agentId: 'a1', name: 'second', prompt: 'carry on', creationId: CREATION }])
    const bare = await forkOf({ agentId: 'a1', creationId: CREATION })
    expect(bare.run[0][1]).toBe(creationFingerprint({ operation: 'fork', agentId: 'a1', name: null, prompt: null }))
    expect(bare.run[0][4]).toBeUndefined()
    expect(bare.fork).toStrictEqual([{ agentId: 'a1', name: null, prompt: null, creationId: CREATION }])
    const unnamed = await forkOf({ agentId: 'a1', prompt: 'carry on' })
    expect(unnamed.run).toHaveLength(0)
    expect(unnamed.fork).toStrictEqual([{ agentId: 'a1', name: null, prompt: 'carry on' }])
  })

  it('says why a receipt could not be kept, and INTERNAL when the answer cannot be put together', async () => {
    const storage = setup({ receipts: { has: vi.fn(() => false), creator: vi.fn(), createdLaunchModel: vi.fn(() => null), runIntent: vi.fn(), pendingIntents: vi.fn(), pendingIntent: vi.fn(), cancelIntent: vi.fn(), status: vi.fn(), run: vi.fn(() => { throw new AgentCreationReceiptError('CREATION_CONFLICT') }) } })
    expect(await storage.forkAsk({ agentId: 'a1', creationId: CREATION })).toStrictEqual({ error: 'CREATION_CONFLICT' })
    const broken = setup({ receipts: { has: vi.fn(() => false), creator: vi.fn(), createdLaunchModel: vi.fn(() => null), runIntent: vi.fn(), pendingIntents: vi.fn(), pendingIntent: vi.fn(), cancelIntent: vi.fn(), status: vi.fn(), run: vi.fn(() => { throw new Error('bug') }) } })
    expect(await broken.forkAsk({ agentId: 'a1', creationId: CREATION })).toStrictEqual({ error: 'INTERNAL' })
    const frameless = setup({ toProject: vi.fn(async () => { throw new Error('no frame') }) })
    await frameless.forkAsk({ agentId: 'a1', creationId: CREATION })
    await settle()
    await vi.waitFor(() => expect(frameless.replies).toStrictEqual([{ error: 'INTERNAL' }]))
  })
})

describe('agent_create, from a guest', () => {
  // A guest's New Harness never reaches the owner's launch: it is built as the guest's own OS user
  // (core/agents/guestCreate.ts, docs/plans/2026-10-19-guest-machine-sharing-plan.md).
  const guestAsk = async (run: ReturnType<typeof setup>, payload: Record<string, unknown>, guest = 'kim@acme.io') => {
    await run.requests.create(payload, { local: false, guest }, (result) => { run.replies.push(result) })
    return run.replies.at(-1)
  }

  it('is the guest\'s own launch, never the owner\'s, answered as the owner\'s are', async () => {
    const guestCreate = vi.fn(async () => ({ ok: true as const, session: session('guest-agent', { guest: 'kim@acme.io' }) }))
    const run = setup({ guestCreate: () => guestCreate })
    expect(await guestAsk(run, { engine: 'claude', cwd: '/Users/owner' })).toEqual({ agent: { id: 'guest-agent' } })
    expect(guestCreate).toHaveBeenCalledWith({ engine: 'claude', cwd: '/Users/owner' }, 'kim@acme.io')
    expect(run.create).not.toHaveBeenCalled()
    guestCreate.mockResolvedValueOnce({ ok: false, error: 'GUEST_HELPER_REQUIRED', detail: 'Turn it on.' } as never)
    expect(await guestAsk(run, { engine: 'claude' })).toEqual({ error: 'GUEST_HELPER_REQUIRED', detail: 'Turn it on.' })
    guestCreate.mockResolvedValueOnce({ ok: false, error: 'TMUX_UNAVAILABLE' } as never)
    expect(await guestAsk(run, { engine: 'claude' })).toEqual({ error: 'TMUX_UNAVAILABLE' })
  })

  it('keeps a receipt under its creationId, so a retry finds the same harness and a status check what became of it', async () => {
    const guestCreate = vi.fn(async () => ({ ok: true as const, session: session('guest-agent', { guest: 'kim@acme.io' }) }))
    const run = setup({ guestCreate: () => guestCreate, byAgent: (id) => id === 'guest-agent' ? session('guest-agent') : undefined })
    await guestAsk(run, { creationId: CREATION, engine: 'claude' })
    await vi.waitFor(() => expect(run.replies.at(-1)).toEqual({ creationId: CREATION, state: 'created', agent: { id: 'guest-agent' } }))
    await guestAsk(run, { creationId: CREATION, engine: 'claude' })
    await vi.waitFor(() => expect(run.replies).toHaveLength(2))
    expect(guestCreate).toHaveBeenCalledTimes(1)
    // The same id for another launch is a conflict, not a second harness.
    await guestAsk(run, { creationId: CREATION, engine: 'codex' })
    await vi.waitFor(() => expect(run.replies.at(-1)).toEqual({ error: 'CREATION_CONFLICT' }))
  })

  it('records a refusal as the outcome, with its words', async () => {
    const guestCreate = vi.fn(async () => ({ ok: false as const, error: 'GUEST_UNSUPPORTED', detail: 'On a computer shared with you, start a new conversation.' }))
    const run = setup({ guestCreate: () => guestCreate })
    await guestAsk(run, { creationId: CREATION, engine: 'claude' })
    await vi.waitFor(() => expect(run.replies.at(-1)).toEqual({ creationId: CREATION, state: 'failed', failure: { code: 'GUEST_UNSUPPORTED', detail: 'On a computer shared with you, start a new conversation.' } }))
    guestCreate.mockResolvedValueOnce({ ok: false, error: 'TMUX_UNAVAILABLE' } as never)
    await guestAsk(run, { creationId: 'creation-fedcba9876543210', engine: 'claude' })
    await vi.waitFor(() => expect(run.replies.at(-1)).toEqual({ creationId: 'creation-fedcba9876543210', state: 'failed', failure: { code: 'TMUX_UNAVAILABLE' } }))
  })

  it('starts nothing on a machine that cannot start a guest\'s harness, or for an id that is not one', async () => {
    expect(await guestAsk(setup(), { engine: 'claude' })).toEqual({ error: 'GUEST_NOT_ALLOWED' })
    expect(await guestAsk(setup({ guestCreate: () => null }), { engine: 'claude' })).toEqual({ error: 'GUEST_NOT_ALLOWED' })
    const guestCreate = vi.fn()
    expect(await guestAsk(setup({ guestCreate: () => guestCreate }), { creationId: 'short', engine: 'claude' })).toEqual({ error: 'INVALID_CREATION_ID' })
    expect(guestCreate).not.toHaveBeenCalled()
  })

  it('answers INTERNAL when its receipt cannot be kept or its answer cannot be built', async () => {
    const guestCreate = vi.fn(async () => ({ ok: true as const, session: session('guest-agent') }))
    const broken = setup({ guestCreate: () => guestCreate })
    vi.spyOn(broken.deps.receipts, 'run').mockImplementation(() => { throw new Error('disk full') })
    expect(await guestAsk(broken, { creationId: CREATION, engine: 'claude' })).toEqual({ error: 'INTERNAL' })
    const conflict = setup({ guestCreate: () => guestCreate })
    vi.spyOn(conflict.deps.receipts, 'run').mockImplementation(() => { throw new AgentCreationReceiptError('CREATION_CONFLICT') })
    expect(await guestAsk(conflict, { creationId: CREATION, engine: 'claude' })).toEqual({ error: 'CREATION_CONFLICT' })
    const unbuilt = setup({ guestCreate: () => guestCreate, toProject: async () => { throw new Error('gone') }, byAgent: () => session('guest-agent') })
    vi.spyOn(unbuilt.deps.receipts, 'run').mockResolvedValue({ state: 'created', agentId: 'guest-agent' })
    await guestAsk(unbuilt, { creationId: CREATION, engine: 'claude' })
    await vi.waitFor(() => expect(unbuilt.replies.at(-1)).toEqual({ error: 'INTERNAL' }))
  })
})

describe('agent_create_status and agent_create_cancel, by who created the launch', () => {
  // A guest sees and cancels only its own creations; for anyone else's id it hears what an unknown id gets.
  const KIM = 'kim@acme.io', LEE = 'lee@acme.io'
  const OTHER = 'creation-fedcba9876543210'
  const guestCreate = () => vi.fn(async () => ({ ok: true as const, session: session('guest-agent', { guest: KIM }) }))
  const as = (run: ReturnType<typeof setup>, guest?: string) => ({
    status: async (creationId: string) => { const answer = vi.fn(); await run.requests.createStatus({ creationId }, guest ? { local: false, guest } : { local: true }, answer); return answer.mock.calls.at(-1)![0] },
    cancel: async (creationId: string) => { const answer = vi.fn(); await run.requests.cancelCreate({ creationId }, guest ? { local: false, guest } : { local: true }, answer); return answer.mock.calls.at(-1)![0] },
  })
  const ownerHeld = async (run: ReturnType<typeof setup>, id = CREATION) => {
    vi.mocked(parseNewAgentModel).mockReturnValue({ state: 'ok', selection: { model: 'fixture-model', grid: 'fixture-grid' } })
    resolveNewAgentModel.mockResolvedValue(null)
    await run.ask({ engine: 'claude', cwd: '/fixture/work', creationId: id })
    await vi.waitFor(() => expect(run.replies.at(-1)).toMatchObject({ state: 'pending' }))
  }
  const guestMade = async (run: ReturnType<typeof setup>, guest = KIM, id = CREATION) => {
    await run.requests.create({ creationId: id, engine: 'claude' }, { local: false, guest }, (result) => { run.replies.push(result) })
    await vi.waitFor(() => expect(run.replies.at(-1)).toMatchObject({ creationId: id, state: 'created' }))
  }
  const withGuests = () => setup({ guestCreate: guestCreate, byAgent: (id) => id === 'guest-agent' || id === 'new-agent' ? session(id) : undefined })

  it('answers a guest for the owner\'s pending creation exactly as for an unknown id, and cancels nothing', async () => {
    const run = withGuests()
    await ownerHeld(run)
    const unknown = await as(run, KIM).status(OTHER)
    expect(unknown).toEqual({ creationId: OTHER, state: 'missing' })
    expect(await as(run, KIM).status(CREATION)).toEqual({ ...unknown, creationId: CREATION })
    expect(await as(run, KIM).cancel(CREATION)).toEqual({ creationId: CREATION, state: 'missing' })
    expect(await as(run, KIM).cancel(OTHER)).toEqual({ creationId: OTHER, state: 'missing' })
    expect(await as(run).status(CREATION)).toMatchObject({ state: 'pending' })
    // The guest's cancel of an unknown id wrote nothing: no cancelled mark, no receipt file.
    expect(await as(run).status(OTHER)).toEqual({ creationId: OTHER, state: 'missing' })
    expect(existsSync(join(dir, `receipts-${stores}`, `${OTHER}.json`))).toBe(false)
  })

  it('answers a guest for the owner\'s finished creation as for an unknown id, and a cancel leaves it', async () => {
    const run = withGuests()
    await run.ask({ engine: 'claude', cwd: '/fixture/work', creationId: CREATION })
    await vi.waitFor(() => expect(run.replies.at(-1)).toMatchObject({ state: 'created' }))
    expect(await as(run, KIM).status(CREATION)).toEqual({ creationId: CREATION, state: 'missing' })
    expect(await as(run, KIM).cancel(CREATION)).toEqual({ creationId: CREATION, state: 'missing' })
    expect(await as(run).status(CREATION)).toMatchObject({ state: 'created', agent: { id: 'new-agent' } })
  })

  it('keeps one guest\'s creation from another, and shows a guest its own', async () => {
    const run = withGuests()
    await guestMade(run, KIM)
    expect(await as(run, LEE).status(CREATION)).toEqual({ creationId: CREATION, state: 'missing' })
    expect(await as(run, LEE).cancel(CREATION)).toEqual({ creationId: CREATION, state: 'missing' })
    expect(await as(run, KIM).status(CREATION)).toEqual({ creationId: CREATION, state: 'created', agent: { id: 'guest-agent' } })
    expect(await as(run, KIM).cancel(CREATION)).toMatchObject({ creationId: CREATION, state: 'created' })
  })

  it('lets the owner read and cancel its own creations and a guest\'s', async () => {
    const run = withGuests()
    await guestMade(run, KIM)
    expect(await as(run).status(CREATION)).toMatchObject({ state: 'created', agent: { id: 'guest-agent' } })
    await ownerHeld(run, OTHER)
    expect(await as(run).status(OTHER)).toMatchObject({ state: 'pending' })
    expect(await as(run).cancel(OTHER)).toEqual({ creationId: OTHER, state: 'cancelled' })
    expect(await as(run).cancel(CREATION)).toMatchObject({ state: 'created' })
  })

  it('treats a receipt written before creators were recorded as the owner\'s, and keeps a guest\'s across a restart', async () => {
    const run = withGuests()
    await guestMade(run, KIM)
    const reloaded = createLaunchRequests({ ...run.deps, receipts: new AgentCreationReceipts(join(dir, `receipts-${stores}`)) })
    stopRequests.push(reloaded.stop)
    const reread = async (guest: string | undefined, id: string) => {
      const answer = vi.fn(); await reloaded.createStatus({ creationId: id }, guest ? { local: false, guest } : { local: true }, answer); return answer.mock.calls.at(-1)![0]
    }
    expect(await reread(KIM, CREATION)).toMatchObject({ state: 'created' })
    expect(await reread(LEE, CREATION)).toEqual({ creationId: CREATION, state: 'missing' })
    writeFileSync(join(dir, `receipts-${stores}`, `${OTHER}.json`),
      JSON.stringify({ version: 1, fingerprint: creationFingerprint({ old: true }), outcome: { state: 'created', agentId: 'new-agent' } }), { mode: 0o600 })
    expect(await reread(KIM, OTHER)).toEqual({ creationId: OTHER, state: 'missing' })
    expect(await reread(undefined, OTHER)).toMatchObject({ state: 'created' })
  })

  it('refuses a guest that reuses the owner\'s creation id, without telling what became of it', async () => {
    const run = withGuests()
    await run.ask({ engine: 'claude', cwd: '/fixture/work', creationId: CREATION })
    await vi.waitFor(() => expect(run.replies.at(-1)).toMatchObject({ state: 'created' }))
    run.replies.length = 0
    await run.requests.create({ creationId: CREATION, engine: 'claude' }, { local: false, guest: KIM }, (result) => { run.replies.push(result) })
    expect(run.replies).toEqual([{ error: 'CREATION_CONFLICT' }])
    await ownerHeld(run, OTHER)
    run.replies.length = 0
    await run.requests.create({ creationId: OTHER, engine: 'claude' }, { local: false, guest: KIM }, (result) => { run.replies.push(result) })
    expect(run.replies).toEqual([{ error: 'CREATION_CONFLICT' }])
  })

  it('lets a guest repeat its own create and still get its receipt', async () => {
    const run = withGuests()
    await guestMade(run, KIM)
    run.replies.length = 0
    await run.requests.create({ creationId: CREATION, engine: 'claude' }, { local: false, guest: KIM }, (result) => { run.replies.push(result) })
    await vi.waitFor(() => expect(run.replies).toEqual([{ creationId: CREATION, state: 'created', agent: { id: 'guest-agent' } }]))
  })

  it('refuses an invalid id to a guest as to anyone, and hides damaged evidence from a guest but not from the owner', async () => {
    const run = withGuests()
    expect(await as(run, KIM).status('short')).toEqual({ error: 'INVALID_CREATION_ID' })
    expect(await as(run, KIM).cancel('short')).toEqual({ error: 'INVALID_CREATION_ID' })
    const damaged = () => { throw new AgentCreationReceiptError('CREATION_STORAGE_FAILED') }
    vi.spyOn(run.deps.receipts, 'creator').mockImplementation(damaged)
    expect(await as(run, KIM).status(CREATION)).toEqual({ creationId: CREATION, state: 'missing' })
    expect(await as(run, KIM).cancel(CREATION)).toEqual({ creationId: CREATION, state: 'missing' })
    vi.spyOn(run.deps.receipts, 'status').mockImplementation(damaged)
    vi.spyOn(run.deps.receipts, 'cancelIntent').mockImplementation(damaged)
    expect(await as(run).status(CREATION)).toEqual({ error: 'CREATION_STORAGE_FAILED' })
    expect(await as(run).cancel(CREATION)).toEqual({ error: 'CREATION_STORAGE_FAILED' })
  })

  it('answers INTERNAL, not missing, when a guest\'s creator lookup fails for another reason', async () => {
    const run = withGuests()
    vi.spyOn(run.deps.receipts, 'creator').mockImplementation(() => { throw new Error('bug') })
    expect(await as(run, KIM).status(CREATION)).toEqual({ error: 'INTERNAL' })
  })
})
