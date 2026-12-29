import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LINKED_FILE } from '../../lib/claudeHomes.js'
import { linkClaudeProfile } from '../../lib/claudeProfiles.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { LaunchOverridesResult } from '../../lib/launchOverrides.js'
import type { RestartAnswer } from '../../engines/worker/restartProtocol.js'
import { createRestoreLaunch } from './restoreLaunch.js'
import { WindowsBatchLaunchRefused } from '../../lib/windows/launch.js'
import { createLaunchHelpers } from './launch.js'
import { createLaunchAuthority } from './launchAuthority.js'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { buildEngineCommandArgv } from '../../lib/engineLaunch.js'
import { DID_NOT_START } from '../../lib/restoreAgents.js'
import type { FolderAnswer } from '../../lib/folderCheck.js'
import { FOLDER_HELD, folderNotAnswering, FOLDER_NOT_ANSWERING, WORKSPACE_GONE } from '../../lib/workspaceCheck.js'

/** The login shell's environment, as a launch reads it. */
const shell = vi.hoisted(() => ({ environment: {} as Record<string, string> }))
vi.mock('../../lib/workspaceCheck.js', async (real) => {
  const actual = await real<typeof import('../../lib/workspaceCheck.js')>()
  return { ...actual, folderNotAnswering: vi.fn(actual.folderNotAnswering) }
})
vi.mock('../../engines/kit/launchExecutable.js', async (real) => ({ ...await real<object>(), launchEnvironment: async () => ({ ...shell.environment }) }))

const entry = { agentId: 'agent', sessionId: 'conversation', cwd: '/workspace' } as RegisteredSession
const built: Extract<LaunchOverridesResult, { ok: true }> = { ok: true, overrides: { env: {}, extraArgs: [], clearEnv: [] } }
const setup = () => {
  const deps = {
    checkFolder: vi.fn(async (_path: string): Promise<FolderAnswer> => 'folder'),
    relaunchOverrides: vi.fn(async (): Promise<LaunchOverridesResult> => built),
    downgradedPermission: vi.fn(async () => ({ bypassPermission: false })),
    prepareSessionResume: vi.fn(async (_entry: RegisteredSession, _current: () => boolean) => {}), refreshGridWebSearch: vi.fn(),
    askRunning: vi.fn(async (_entry: RegisteredSession, _launch: object): Promise<RestartAnswer | null> => null),
    launch: vi.fn((_entry: RegisteredSession, _opts: object, ..._rest: unknown[]): { argv: string[] } => ({ argv: ['engine'] })),
    receipts: { firstLaunchTask: vi.fn((_id: string, _agentId: string, _kind: 'create' | 'fork'): { task: string | null } | null => ({ task: 'fix it' })) },
  }
  return { deps, build: createRestoreLaunch(deps) }
}

describe('a guest\'s harness at boot', () => {
  it('is never relaunched as the owner: refused before a workspace or service is touched', async () => {
    const { deps, build } = setup()
    expect(await build({ ...entry, guest: 'kim@acme.io' } as RegisteredSession, { current: () => true }))
      .toEqual({ error: 'GUEST_HARNESS', detail: expect.stringContaining('shared with you') })
    expect(deps.checkFolder).not.toHaveBeenCalled()
    expect(deps.launch).not.toHaveBeenCalled()
  })
})

describe('a restore launch Windows refuses', () => {
  it('fails that row alone, with its reason; any other error is thrown on', async () => {
    const { deps, build } = setup()
    deps.launch.mockImplementationOnce(() => { throw new WindowsBatchLaunchRefused('claude', 'C:\\tools\\claude.cmd') })
    expect(await build(entry, { current: () => true })).toEqual({ error: 'ENGINE_LAUNCH_REFUSED', detail: expect.stringContaining('claude.cmd is a batch file') })
    deps.launch.mockImplementationOnce(() => { throw new Error('fixture') })
    await expect(build(entry, { current: () => true })).rejects.toThrow('fixture')
  })
})

describe('the grid a restore launch puts its engine on', () => {
  it('is its launch record\'s, as refreshed for this launch, or none on the engine\'s own login, prepared or not', async () => {
    const override = { networkId: 'api', networkName: 'Saved', baseUrl: 'https://saved.example/now/v1', apiKey: 'k', model: 'm' }
    for (const prepare of [undefined, false] as const) {
      const { deps, build } = setup()
      deps.relaunchOverrides.mockResolvedValueOnce({ ok: true, overrides: { ...built.overrides, gridLaunchRecord: { override, webSearch: 'on' } } })
      expect(await build(entry, { current: () => true, prepare })).toMatchObject({ grid: { baseUrl: 'https://saved.example/now/v1', model: 'm' } })
      const { model: _model, ...modelless } = override
      deps.relaunchOverrides.mockResolvedValueOnce({ ok: true, overrides: { ...built.overrides, gridLaunchRecord: { override: modelless, webSearch: 'on' } } })
      expect(await build(entry, { current: () => true, prepare })).toMatchObject({ grid: { baseUrl: 'https://saved.example/now/v1', model: null } })
      expect(await build(entry, { current: () => true, prepare })).toMatchObject({ grid: null })
    }
  })
})

describe('a launch built without preparation', () => {
  it('writes neither the conversation nor the row, and builds the same launch', async () => {
    const { deps, build } = setup()
    expect(await build(entry, { resumeSessionId: 'conversation', current: () => true, prepare: false })).toMatchObject({ argv: ['engine'] })
    expect(deps.prepareSessionResume).not.toHaveBeenCalled()
    expect(deps.refreshGridWebSearch).not.toHaveBeenCalled()
    expect(deps.launch).toHaveBeenCalledWith(entry, { resumeSessionId: 'conversation', agentId: 'agent' }, built.overrides, { bypassPermission: false })
    const current = () => true
    const prepared = await build(entry, { resumeSessionId: 'conversation', current })
    expect(prepared).toEqual({ argv: ['engine'], grid: null })
    // The history is replaced only while this restore holds.
    expect(deps.prepareSessionResume).toHaveBeenCalledWith(entry, current)
    expect(deps.refreshGridWebSearch).toHaveBeenCalledTimes(1)
  })

  it('hands back what it left out, run later with the overrides it was built with, never asked for again', async () => {
    const { deps, build } = setup()
    deps.downgradedPermission.mockResolvedValue({ bypassPermission: true, permissionMode: 'plan' } as never)
    const launch = await build(entry, { resumeSessionId: 'conversation', current: () => true, prepare: false })
    if (!('argv' in launch) || !launch.deferred) throw new Error('expected a deferred launch')
    expect(launch.deferred.overrides).toBe(built.overrides)
    expect(launch.deferred.permission).toEqual({ bypassPermission: true, permissionMode: 'plan' })
    await launch.deferred.prepare()
    expect(deps.prepareSessionResume).toHaveBeenCalledWith(entry, expect.any(Function))
    expect(deps.refreshGridWebSearch).toHaveBeenCalledWith('agent', built.overrides)
    expect(deps.relaunchOverrides).toHaveBeenCalledTimes(1)
    // A preparation that fails says so to its caller, which falls back (hostMove/moveAgent.ts).
    deps.prepareSessionResume.mockRejectedValueOnce(new Error('rollout unreadable'))
    await expect(launch.deferred!.prepare()).rejects.toThrow('rollout unreadable')
    // Nothing to resume: nothing to prepare, only the grid's web search.
    const fresh = await build(entry, { current: () => true, prepare: false })
    if (!('argv' in fresh) || !fresh.deferred) throw new Error('expected a deferred launch')
    await fresh.deferred.prepare()
    expect(deps.prepareSessionResume).toHaveBeenCalledTimes(2)
    expect(deps.refreshGridWebSearch).toHaveBeenCalledTimes(2)
  })

  it('hands the move\'s own wait to the repair: once the move stops waiting, the history is left as it is', async () => {
    const { deps, build } = setup()
    const launch = await build(entry, { resumeSessionId: 'conversation', current: () => true, prepare: false })
    if (!('argv' in launch) || !launch.deferred) throw new Error('expected a deferred launch')
    let waiting = true
    await launch.deferred.prepare(() => waiting)
    const holds = vi.mocked(deps.prepareSessionResume).mock.lastCall![1]
    expect(holds()).toBe(true)
    waiting = false
    expect(holds()).toBe(false)
  })

  it('writes no grid for a move that stopped holding while its history was prepared', async () => {
    const { deps, build } = setup()
    let current = true
    const launch = await build(entry, { resumeSessionId: 'conversation', current: () => current, prepare: false })
    if (!('argv' in launch) || !launch.deferred) throw new Error('expected a deferred launch')
    deps.prepareSessionResume.mockImplementationOnce(async () => { current = false })
    await launch.deferred.prepare()
    expect(deps.refreshGridWebSearch).not.toHaveBeenCalled()
  })
})

// The restore after a reboot is a restart (#6038): once its conversation is prepared, the engine's worker is asked what
// that conversation ran, and the launch passes it in place of the launch model's words.
describe('the restore after a reboot keeps what each agent ran', () => {
  const claude = { ...entry, engine: 'claude', transcriptPath: '/fixture/conversation.jsonl' } as RegisteredSession
  const launchModel = { ...built.overrides, extraArgs: ['--model', 'claude-opus-4-1', '--effort', 'high', '--add-dir', '/fixture/notes'] }

  it('a restore asks after the conversation is prepared, and launches with the answer', async () => {
    const answers: Array<[RestartAnswer, string[]]> = [
      [{ args: ['--effort', 'xhigh'], rule: 'command' }, ['--add-dir', '/fixture/notes', '--effort', 'xhigh']],
      // `/effort auto` with no reply since: the launch model's words go, and none come in their place.
      [{ args: [], rule: 'auto' }, ['--add-dir', '/fixture/notes']],
    ]
    for (const [answer, extraArgs] of answers) {
      const { deps, build } = setup()
      const order: string[] = []
      deps.relaunchOverrides.mockResolvedValue({ ok: true, overrides: launchModel })
      deps.prepareSessionResume.mockImplementation(async () => { order.push('prepared') })
      deps.askRunning.mockImplementation(async () => { order.push('asked'); return answer })
      expect(await build(claude, { resumeSessionId: 'conversation', current: () => true })).toEqual({ argv: ['engine'], grid: null })
      expect(order).toEqual(['prepared', 'asked'])
      expect(deps.askRunning).toHaveBeenCalledWith(claude, launchModel)
      expect(deps.launch).toHaveBeenCalledWith(claude, { resumeSessionId: 'conversation', agentId: 'agent' }, { ...launchModel, extraArgs }, { bypassPermission: false })
    }
    // Codex's remembered -m and effort pair go the same way.
    const { deps, build } = setup()
    const codex = { ...claude, engine: 'codex', transcriptPath: '/fixture/rollout-1-conversation.jsonl' } as RegisteredSession
    deps.relaunchOverrides.mockResolvedValue({ ok: true, overrides: { ...built.overrides, extraArgs: ['-m', 'gpt-5.4-mini', '-c', 'model_reasoning_effort="low"'] } })
    deps.askRunning.mockResolvedValue({ args: ['-m', 'gpt-5.5', '-c', 'model_reasoning_effort="xhigh"'], rule: 'thread' })
    await build(codex, { resumeSessionId: 'conversation', current: () => true })
    expect(deps.launch.mock.lastCall![2]).toMatchObject({ extraArgs: ['-m', 'gpt-5.5', '-c', 'model_reasoning_effort="xhigh"'] })
  })

  it('no answer: the launch as built', async () => {
    const { deps, build } = setup()
    deps.relaunchOverrides.mockResolvedValue({ ok: true, overrides: launchModel })
    await build(claude, { resumeSessionId: 'conversation', current: () => true })
    expect(deps.askRunning).toHaveBeenCalledTimes(1)
    expect(deps.launch).toHaveBeenCalledWith(claude, { resumeSessionId: 'conversation', agentId: 'agent' }, launchModel, { bypassPermission: false })
    // A launch that resumes no conversation has none to ask of.
    await build(claude, { current: () => true })
    expect(deps.askRunning).toHaveBeenCalledTimes(1)
    expect(deps.launch.mock.lastCall![2]).toEqual(launchModel)
  })

  it('a host move\'s launch (prepare: false) asks nothing', async () => {
    const { deps, build } = setup()
    deps.askRunning.mockResolvedValue({ args: ['--effort', 'xhigh'], rule: 'command' })
    deps.relaunchOverrides.mockResolvedValue({ ok: true, overrides: launchModel })
    const launch = await build(claude, { resumeSessionId: 'conversation', current: () => true, prepare: false })
    if (!('argv' in launch) || !launch.deferred) throw new Error('expected a deferred launch')
    await launch.deferred.prepare()
    expect(deps.askRunning).not.toHaveBeenCalled()
    expect(deps.launch.mock.lastCall![2]).toEqual(launchModel)
    expect(launch.deferred.overrides).toBe(launchModel)
  })

  it('a restore cancelled while it asks launches nothing', async () => {
    const { deps, build } = setup()
    let current = true
    deps.askRunning.mockImplementation(async () => { current = false; return { args: ['--effort', 'xhigh'], rule: 'command' } })
    expect(await build(claude, { resumeSessionId: 'conversation', current: () => current })).toEqual({ cancelled: true })
    expect(deps.refreshGridWebSearch).not.toHaveBeenCalled()
    expect(deps.launch).not.toHaveBeenCalled()
  })

  it('a restore cancelled while its conversation is prepared asks nothing', async () => {
    const { deps, build } = setup()
    let current = true
    deps.prepareSessionResume.mockImplementationOnce(async () => { current = false })
    expect(await build(claude, { resumeSessionId: 'conversation', current: () => current })).toEqual({ cancelled: true })
    expect(deps.askRunning).not.toHaveBeenCalled()
  })
})

describe('restore preparation keeps session authority in core', () => {
  it.each(['unknown flags', 'changed executable', 'ready'] as const)('preserves native preparation evidence through restore: %s', async stage => {
    const { deps, build } = setup()
    const native = { current: () => stage !== 'changed executable' } as NativeLaunch
    deps.relaunchOverrides.mockResolvedValue({ ok: true, overrides: { ...built.overrides, native } })
    if (stage === 'unknown flags') deps.downgradedPermission.mockResolvedValue({ bypassPermission: false, nativeHold: 'Waiting for executable help.' } as never)
    const result = await build(entry, { current: () => true })
    expect(deps.downgradedPermission).toHaveBeenCalledWith(entry, native)
    if (stage === 'ready') expect(result).toEqual({ argv: ['engine'], grid: null })
    else {
      expect(result).toMatchObject({ held: 'native' })
      expect(deps.launch).not.toHaveBeenCalled()
      expect(deps.refreshGridWebSearch).not.toHaveBeenCalled()
    }
  })

  it.each(['dead process', 'terminal fallback', 'fresh fallback'] as const)('composes preparation for a legitimate %s projection', async projection => {
    const live = { ...entry, engine: 'claude', active: true, launch: { state: 'ready' },
      processIdentity: { pid: 42, startMarker: 'old' }, runtimes: [{ backend: 'tmux', paneId: '%7' }],
    } as RegisteredSession
    const requested = structuredClone(live)
    if (projection === 'dead process') live.processIdentity = null
    if (projection === 'terminal fallback') { requested.engine = 'terminal'; requested.sessionId = '' }
    if (projection === 'fresh fallback') live.launch = { state: 'starting' }
    const apiNotes = vi.fn()
    const helpers = createLaunchHelpers({
      authority: createLaunchAuthority({ byAgent: () => live, revision: () => 1, cancelled: () => false }),
      prepareApiTools: apiNotes, setGridLaunch: vi.fn(), prepareResume: async () => ({ repairedItems: 0 }), readRunning: async () => null, runningHosted: () => false,
      launchOverridesDeps: { machine: () => ({ hermesSystemManaged: false }), gridLaunch: vi.fn(),
        capabilities: async () => ({ sessionEnv: true }), writeGridConfigDir: vi.fn(), installCodexHooks: vi.fn(async () => true), readCodexConfig: () => null },
    })
    const { deps } = setup()
    const build = createRestoreLaunch({ ...deps, relaunchOverrides: helpers.relaunchOverrides })
    expect(await build(requested, { current: () => true })).toEqual({ argv: ['engine'], grid: null })
    expect(apiNotes).toHaveBeenCalledWith('/workspace', requested.engine)
    expect(deps.launch).toHaveBeenCalledWith(requested, { agentId: requested.agentId }, expect.any(Object), expect.any(Object))
  })

  it('a richer dispatch fence cancels restore without failing or publishing the replacement', async () => {
    const live = { ...entry, engine: 'claude', dsh: 'fixture/tools', active: true, processIdentity: null,
      runtimes: [{ backend: 'tmux', paneId: '%7' }],
    } as RegisteredSession
    const apiNotes = vi.fn()
    const helpers = createLaunchHelpers({
      authority: createLaunchAuthority({ byAgent: () => live, revision: () => 1, cancelled: () => false }),
      prepareApiTools: apiNotes, setGridLaunch: vi.fn(), prepareResume: async () => ({ repairedItems: 0 }), readRunning: async () => null, runningHosted: () => false,
      launchOverridesDeps: { machine: () => ({ hermesSystemManaged: false }), gridLaunch: vi.fn(),
        capabilities: async () => ({ sessionEnv: true }), writeGridConfigDir: vi.fn(), installCodexHooks: vi.fn(async () => true), readCodexConfig: () => null,
        dshLaunch: async () => { live.permissionMode = 'ask'; return { ok: true, launch: { env: {}, args: [] } } } },
    })
    const { deps } = setup()
    const build = createRestoreLaunch({ ...deps, relaunchOverrides: helpers.relaunchOverrides })
    expect(await build(structuredClone(live), { current: () => true })).toEqual({ cancelled: true })
    expect(live.permissionMode).toBe('ask')
    expect(apiNotes).not.toHaveBeenCalled()
    expect(deps.prepareSessionResume).not.toHaveBeenCalled()
    expect(deps.refreshGridWebSearch).not.toHaveBeenCalled()
    expect(deps.launch).not.toHaveBeenCalled()
  })

  it.each([undefined, 'conversation'])('applies confirmed preparation only to the current owner: resume %s', async resumeSessionId => {
    const { deps, build } = setup()
    expect(await build(entry, { resumeSessionId, current: () => true })).toEqual({ argv: ['engine'], grid: null })
    expect(deps.prepareSessionResume).toHaveBeenCalledTimes(resumeSessionId ? 1 : 0)
    expect(deps.refreshGridWebSearch).toHaveBeenCalledWith('agent', built.overrides)
    expect(deps.launch).toHaveBeenCalledWith(entry, { resumeSessionId, agentId: 'agent' }, built.overrides, { bypassPermission: false })
  })

  it.each(['Store', 'permission'] as const)('a replacement arriving during %s leaves its transcript, tail and grid untouched', async stage => {
    const { deps, build } = setup()
    let answer!: () => void
    const pending = new Promise<void>(resolve => { answer = resolve })
    if (stage === 'Store') deps.relaunchOverrides.mockImplementation(async () => { await pending; return built })
    else deps.downgradedPermission.mockImplementation(async () => { await pending; return { bypassPermission: false } })
    let current = true
    const replacement = { transcript: 'new turn', tail: 42, grid: 'new grid' }
    deps.prepareSessionResume.mockImplementation(async () => { replacement.transcript = 'repaired old turn'; replacement.tail = 0 })
    deps.refreshGridWebSearch.mockImplementation(() => { replacement.grid = 'old grid' })
    const result = build(entry, { resumeSessionId: 'conversation', current: () => current })
    await vi.waitFor(() => expect(stage === 'Store' ? deps.relaunchOverrides : deps.downgradedPermission).toHaveBeenCalled())
    current = false
    answer()
    expect(await result).toEqual({ cancelled: true })
    expect(replacement).toEqual({ transcript: 'new turn', tail: 42, grid: 'new grid' })
    expect(deps.launch).not.toHaveBeenCalled()
  })

  it('a missing folder fails with today\'s code and words, before asking any service', async () => {
    const { deps, build } = setup()
    deps.checkFolder.mockResolvedValue('missing')
    expect(await build(entry, { current: () => true })).toEqual({ error: 'CWD_NOT_FOUND', detail: WORKSPACE_GONE })
    expect(deps.checkFolder).toHaveBeenCalledWith('/workspace')
    expect(deps.relaunchOverrides).not.toHaveBeenCalled()
  })

  it('a row whose folder\'s computer does not answer is held for its folder, with the words, before anything else is asked', async () => {
    const { deps, build } = setup()
    deps.checkFolder.mockResolvedValue('not-answering')
    // Its own hold, never its pass's: the other rows' folders may answer.
    // True as well when its computer answers and only the share is gone: either is a network error, held alike.
    expect(await build(heldCreate, { current: () => true })).toEqual({ held: 'folder', holdScope: 'workspace',
      detail: 'The network folder this agent works in is unavailable. It starts by itself when the folder is back.' })
    expect(deps.receipts.firstLaunchTask).not.toHaveBeenCalled()
    expect(deps.relaunchOverrides).not.toHaveBeenCalled()
    expect(deps.launch).not.toHaveBeenCalled()
  })

  it('a row stopped while its folder was asked is cancelled', async () => {
    const { deps, build } = setup()
    let current = true
    deps.checkFolder.mockImplementationOnce(async () => { current = false; return 'folder' })
    expect(await build(entry, { current: () => current })).toEqual({ cancelled: true })
    expect(deps.relaunchOverrides).not.toHaveBeenCalled()
  })

  it.each([null, ''])('a row with no folder asks nothing: %j', async cwd => {
    const { deps, build } = setup()
    expect(await build({ ...entry, cwd } as RegisteredSession, { current: () => true })).toEqual({ argv: ['engine'], grid: null })
    expect(deps.checkFolder).not.toHaveBeenCalled()
  })

  it.each([false, true])('preserves refusal or the specific held reason: held %s', async held => {
    const { deps, build } = setup()
    deps.relaunchOverrides.mockResolvedValue({ ok: false, error: 'PREPARATION', detail: 'review required',
      ...(held ? { unavailable: 'store', holdScope: 'workspace' as const } : {}) })
    expect(await build(entry, { current: () => true })).toEqual(held
      ? { held: 'store', detail: 'review required', holdScope: 'workspace' }
      : { error: 'PREPARATION', detail: 'review required' })
    expect(deps.prepareSessionResume).not.toHaveBeenCalled()
    expect(deps.downgradedPermission).not.toHaveBeenCalled()
  })

  // The history is prepared a chunk at a time now (engines/kit/resumeRepair.ts): the restore may have stopped holding
  // by the time it is done, and then it launches nothing and writes no grid.
  it('a restore that stops holding while its history is prepared is cancelled, with nothing written after', async () => {
    const { deps, build } = setup()
    let current = true
    deps.prepareSessionResume.mockImplementationOnce(async () => { current = false })
    expect(await build(entry, { resumeSessionId: 'conversation', current: () => current })).toEqual({ cancelled: true })
    expect(deps.refreshGridWebSearch).not.toHaveBeenCalled()
    expect(deps.launch).not.toHaveBeenCalled()
  })

  it.each([new Error('unreadable'), 'unreadable'])('reports resume repair errors without applying grid changes', async error => {
    const { deps, build } = setup()
    deps.prepareSessionResume.mockImplementation(async () => { throw error })
    expect(await build(entry, { resumeSessionId: 'conversation', current: () => true }))
      .toEqual({ error: 'RESUME_PREPARATION_FAILED', detail: 'unreadable' })
    expect(deps.refreshGridWebSearch).not.toHaveBeenCalled()
  })
})

it('keeps unadmitted external work held before workspace checks, service preparation or transcript writes', async () => {
  for (const phase of ['waiting', 'quitting', 'cancelled'] as const) {
    for (const launch of [undefined, { state: 'held', service: 'search', detail: 'Waiting for the old terminal.' }]) {
      const { deps, build } = setup()
      const pending = { ...entry, sessionId: '', externalResume: { phase }, launch } as RegisteredSession
      expect(await build(pending, { current: () => true })).toMatchObject({ held: 'search', holdScope: 'workspace' })
      expect(deps.checkFolder).not.toHaveBeenCalled()
      expect(deps.relaunchOverrides).not.toHaveBeenCalled()
      expect(deps.prepareSessionResume).not.toHaveBeenCalled()
    }
  }
})

// The adoption holds it for its folder when its computer does not answer (externalResume.ts): a held pass rewriting it
// as held for search would drop it from the start's count of rows held for a folder, and its restart's call.
it('keeps unadmitted external work its adoption held for its folder held for it, asking nothing', async () => {
  const { deps, build } = setup()
  const launch = { state: 'held', service: 'folder', detail: FOLDER_HELD }
  const pending = { ...entry, sessionId: '', externalResume: { phase: 'waiting' }, launch } as RegisteredSession
  expect(await build(pending, { current: () => true })).toEqual({ held: 'folder', holdScope: 'workspace', detail: FOLDER_HELD })
  expect(deps.checkFolder).not.toHaveBeenCalled()
})

// A first launch the guard held (no conversation, `startsAgain`): its own pane is the held shell, and its request is
// rebuilt from the receipt the row names (2026-11-25).
const guardHeldLaunch = { state: 'held', service: 'native', nativeToken: 'token-1', startsAgain: true, detail: 'Starting again.' } as const
const heldCreate = { agentId: 'agent', sessionId: '', cwd: '/workspace', engine: 'claude', creationId: 'intent-1', launch: guardHeldLaunch } as RegisteredSession
const heldFork = { ...heldCreate, engine: 'codex', forkedFrom: { agentId: 'source', name: 'Source', sessionId: 'source-conversation' } } as RegisteredSession

describe('a held first launch', () => {
  it('relaunches a held create with the first task its intent kept', async () => {
    const { deps, build } = setup()
    expect(await build(heldCreate, { current: () => true })).toEqual({ argv: ['engine'], grid: null })
    expect(deps.receipts.firstLaunchTask).toHaveBeenCalledWith('intent-1', 'agent', 'create')
    expect(deps.launch).toHaveBeenCalledWith(heldCreate, { agentId: 'agent', firstPrompt: 'fix it' }, built.overrides, { bypassPermission: false })
  })

  it('relaunches a held native fork as the fork again, with the task its receipt kept', async () => {
    const { deps, build } = setup()
    expect(await build(heldFork, { current: () => true })).toEqual({ argv: ['engine'], grid: null })
    expect(deps.receipts.firstLaunchTask).toHaveBeenCalledWith('intent-1', 'agent', 'fork')
    expect(deps.launch).toHaveBeenCalledWith(heldFork, { agentId: 'agent', firstPrompt: 'fix it', forkSessionId: 'source-conversation' },
      built.overrides, { bypassPermission: false })
  })

  it('adds nothing to the argv of an engine that takes its task typed', async () => {
    const { deps, build } = setup()
    // Its task is the row's `firstTask`, typed once after ready (registry.takeFirstTask).
    const typed = { ...heldCreate, engine: 'openclaw', firstTask: 'fix it' } as RegisteredSession
    expect(await build(typed, { current: () => true })).toEqual({ argv: ['engine'], grid: null })
    expect(deps.receipts.firstLaunchTask).toHaveBeenCalledWith('intent-1', 'agent', 'create')
    expect(deps.launch).toHaveBeenCalledWith(typed, { agentId: 'agent' }, built.overrides, { bypassPermission: false })
  })

  it.each([[heldCreate, {}], [heldFork, { forkSessionId: 'source-conversation' }]])('a task none was given adds none', async (row, fork) => {
    const { deps, build } = setup()
    deps.receipts.firstLaunchTask.mockReturnValue({ task: null })
    expect(await build(row, { current: () => true })).toEqual({ argv: ['engine'], grid: null })
    expect(deps.launch).toHaveBeenCalledWith(row, { agentId: 'agent', ...fork }, built.overrides, { bypassPermission: false })
  })

  it.each([
    ['no creation id', { ...heldCreate, creationId: undefined }, false],
    ['a receipt that cannot say', heldCreate, true],
    ['a handoff fork', { ...heldFork, engine: 'opencode' }, false],
    ['a fork without the session it forked', { ...heldFork, forkedFrom: { agentId: 'source', name: 'Source' } }, false],
  ] as const)('refuses %s: the harness did not start, and nothing is launched', async (_case, row, asked) => {
    const { deps, build } = setup()
    deps.receipts.firstLaunchTask.mockReturnValue(null)
    expect(await build(row as RegisteredSession, { current: () => true })).toEqual({ error: DID_NOT_START.error, detail: DID_NOT_START.detail })
    expect(deps.receipts.firstLaunchTask).toHaveBeenCalledTimes(asked ? 1 : 0)
    expect(deps.relaunchOverrides).not.toHaveBeenCalled()
    expect(deps.launch).not.toHaveBeenCalled()
  })

  it('reads no receipt for any other row', async () => {
    const rows: [RegisteredSession, string | undefined][] = [
      // A guard-held conversation: its resume of today.
      [{ ...heldCreate, sessionId: 'conversation' } as RegisteredSession, 'conversation'],
      [{ ...heldFork, sessionId: 'conversation' } as RegisteredSession, 'conversation'],
      // Held without the guard's proof, starting, ready: none is a held first launch.
      [{ ...heldCreate, launch: { state: 'held', service: 'native', nativeToken: 'token-1', detail: 'Waiting.' } } as RegisteredSession, undefined],
      [{ ...heldCreate, launch: { state: 'starting', nativeToken: 'token-1' } } as RegisteredSession, undefined],
      [{ ...heldCreate, launch: { state: 'ready' } } as RegisteredSession, undefined],
    ]
    for (const [row, resumeSessionId] of rows) {
      const { deps, build } = setup()
      expect(await build(row, { ...(resumeSessionId ? { resumeSessionId } : {}), current: () => true })).toEqual({ argv: ['engine'], grid: null })
      expect(deps.receipts.firstLaunchTask).not.toHaveBeenCalled()
      expect(deps.launch).toHaveBeenCalledWith(row, { ...(resumeSessionId ? { resumeSessionId } : {}), agentId: 'agent' }, built.overrides, { bypassPermission: false })
    }
  })

  // Review Focus 3: the task is handed on as the create launched it, one argv word, nothing read into it.
  it('hands the task on byte for byte', async () => {
    const task = 'it\'s "$(rm -rf ~)" `x`\nnext'
    const { deps, build } = setup()
    deps.receipts.firstLaunchTask.mockReturnValue({ task })
    deps.launch.mockImplementation((row: RegisteredSession, opts: object) => ({ argv: buildEngineCommandArgv(row.engine, opts) }))
    const launched = await build(heldCreate, { current: () => true })
    if (!('argv' in launched)) throw new Error('expected a launch')
    expect(launched.argv.filter(word => word.includes('rm -rf'))).toEqual([task])
    expect(launched.argv.at(-1)).toBe(task)
  })
})

describe('a Claude Code started by hand on an account of its own, at boot (#5751)', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'restore-own-home-'))
    shell.environment = { HOME: join(root, 'home') }
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks(); vi.mocked(folderNotAnswering).mockReset()
    rmSync(root, { recursive: true, force: true })
    rmSync(LINKED_FILE, { force: true })
  })
  /** Its row names no home, and its conversation is in [home]. */
  const byHand = (home: string): RegisteredSession => {
    const transcriptPath = join(home, 'projects', '-work', 'conversation.jsonl')
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(transcriptPath, '{}\n')
    return { ...entry, engine: 'claude', transcriptPath } as RegisteredSession
  }

  it('is launched in the home the person added that holds its conversation', async () => {
    const { deps, build } = setup(), a = join(root, 'a'), row = byHand(a), current = () => true
    await linkClaudeProfile(a)
    expect(await build(row, { resumeSessionId: 'conversation', current })).toMatchObject({ argv: ['engine'] })
    expect(deps.relaunchOverrides).toHaveBeenCalledWith(row, { ...row, claudeHome: a }, current)
  })

  it('in a home nobody added: fails in words, and nothing is launched', async () => {
    const { deps, build } = setup()
    expect(await build(byHand(join(root, 'stranger')), { resumeSessionId: 'conversation', current: () => true })).toEqual({ error: 'HOME_UNSUPPORTED',
      detail: 'This conversation is in a Claude Code folder that isn\'t one of your accounts, so Harness can\'t resume it. Open it there by hand.' })
    expect(deps.relaunchOverrides).not.toHaveBeenCalled()
    expect(deps.launch).not.toHaveBeenCalled()
  })

  it('whose conversation is on a computer that does not answer: held for its account folder, in words that name it, and nothing is launched', async () => {
    const { deps, build } = setup(), row = byHand(join(root, 'a'))
    vi.mocked(folderNotAnswering).mockImplementation(async (path) => path === dirname(row.transcriptPath!)
      ? { ok: false, error: 'CWD_NOT_FOUND', detail: FOLDER_NOT_ANSWERING } : null)
    expect(await build(row, { resumeSessionId: 'conversation', current: () => true })).toEqual({ held: 'folder', holdScope: 'workspace',
      detail: 'The computer this agent\'s account folder is on does not answer. It starts by itself once it does.' })
    expect(deps.relaunchOverrides).not.toHaveBeenCalled()
  })
})

describe('a harness whose row names a home on no list, at boot (#6416)', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'restore-unlisted-home-'))
    shell.environment = { HOME: join(root, 'home') }
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })

  it.each([['claude', 'claudeHome', '.claude', 'projects'], ['codex', 'codexHome', '.codex', 'sessions']] as const)(
    '%s: its launch says the home it is on from then on, with its conversation, or none for a fresh start', async (engine, field, folder, sessions) => {
      const { deps, build } = setup(), mine = join(root, 'mine'), standard = join(root, 'home', folder, sessions), file = join('-work', 'conversation.jsonl')
      mkdirSync(join(standard, '-work'), { recursive: true })
      writeFileSync(join(standard, file), '{}\n')
      mkdirSync(mine)
      symlinkSync(standard, join(mine, sessions), 'junction')
      const row = { ...entry, engine, [field]: mine, transcriptPath: join(mine, sessions, file), resumeOnly: true } as RegisteredSession, current = () => true
      expect(await build(row, { resumeSessionId: 'conversation', current }))
        .toMatchObject({ home: { home: null, transcriptPath: join(standard, file), resumeOnly: true } })
      expect(await build(row, { current })).toMatchObject({ home: { home: null, transcriptPath: null, resumeOnly: true } })
      expect(await build({ ...row, [field]: null, transcriptPath: join(standard, file) }, { resumeSessionId: 'conversation', current })).not.toHaveProperty('home')
      expect(deps.launch).toHaveBeenCalledTimes(3)
    })
})
