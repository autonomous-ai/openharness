/** The real receipt → create → native hook proof → trust composition, with no real pane. */
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CreateAgentDeps } from './create.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { writeExecutable } from '../../testing/executableFixture.js'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('../../lib/createAgentPane.js', () => ({ createAndRegisterPane: spawn }))
let root: string
let stop: (() => void) | undefined
/** Another program's write, as a preparation waits on the disk. */
let flushing: (() => void) | undefined
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'native-create-composition-'))
  for (const key of ['HOME', 'ADAPTER_DATA_DIR', 'ADAPTER_RUNTIME_DIR', 'HARNESS_AUTH_DIR', 'HARNESS_HOOK_ROUTES_DIR', 'CODEX_HOME']) {
    const value = join(root, key.toLowerCase())
    mkdirSync(value, { recursive: true }); vi.stubEnv(key, value)
  }
  vi.stubEnv('USERPROFILE', join(root, 'home'))
  for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'ZDOTDIR', 'CODEX_PATH', 'CLAUDE_CONFIG_DIR', 'HARNESS_OS']) vi.stubEnv(key, '')
  const bin = join(root, 'bin'); mkdirSync(bin)
  writeExecutable(join(bin, 'codex'), '#!/bin/sh\nif [ "$1" = --version ]; then printf "codex-cli 0.160.0\\n"; else printf "%s\\n" "--no-daemon --approve-for-me"; fi\n')
  vi.stubEnv('SHELL', '/bin/sh'); vi.stubEnv('PATH', bin)
  writeFileSync(join(process.env.CODEX_HOME!, 'config.toml'), 'model_provider = "openai"\n')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.resetModules(); spawn.mockReset()
  // These fixtures sit seven folders deep on macOS (vitest.tmpdir.ts), so a Codex preparation here makes 32 fsyncs where ~/.codex
  // makes 20. In six parallel runs at load 12-16 (2026-11-10), ten deep, its 44 took up to 6.4 s, past the product's 5 s; ~/.codex's
  // took 2.4-3.1 s.
  // Mocked after the reset, so each test still gets its own copy of the module: vi.mock's would outlive it.
  vi.doMock('../../engines/kit/nativeHookFiles.js', async original => {
    const actual = await original<typeof import('../../engines/kit/nativeHookFiles.js')>()
    return { ...actual, runHookPreparation: (...[files, work, options]: Parameters<typeof actual.runHookPreparation>) =>
      actual.runHookPreparation(files, attempt => work(flushing ? { ...attempt, flush: fd => { flushing?.(); return attempt.flush(fd) } } : attempt),
        { ...options, timeoutMs: 30_000 }) }
  })
})
afterEach(() => {
  stop?.(); stop = undefined; flushing = undefined
  vi.restoreAllMocks(); vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('records Claude trust at its captured shell home when that shell omitted CLAUDE_CONFIG_DIR', async () => {
  const { folderTrust } = await import('../../engines/launchPrep.js')
  const selected = join(root, 'selected-home'); mkdirSync(selected)
  const config = join(selected, '.claude.json'); writeFileSync(config, '{}\n')
  const ambient = join(process.env.HOME!, '.claude.json'); writeFileSync(ambient, '{}\n')
  expect(folderTrust('claude', null, { HOME: selected })!.record('/fixture/work')).toBe('trusted')
  expect(JSON.parse(readFileSync(config, 'utf8')).projects['/fixture/work'].hasTrustDialogAccepted).toBe(true)
  expect(readFileSync(ambient, 'utf8')).toBe('{}\n')
}, 30_000) // As the core gate gives every test: with each fsync 100 ms slower this took up to 6.5 s, past the default 5 s.

/** The real requests, receipts and Codex preparation around the pane that [spawn] stands for. [claimed]: run once a create's
 *  request is claimed, right before its dispatch. */
async function composition(pending: RegisteredSession, claimed: () => void = () => {}) {
  const { createAgentCreator } = await import('./create.js')
  const { createLaunchRequests } = await import('./launches.js')
  const { AgentCreationReceipts } = await import('../../lib/agentCreationReceipt.js')
  const { inspectNativeLaunch } = await import('../../engines/nativeLaunch.js')
  const native = vi.fn<NonNullable<CreateAgentDeps['native']>>((engine, source) => inspectNativeLaunch(engine, source))
  const receipts = new AgentCreationReceipts(join(root, 'receipts'))
  const creator = createAgentCreator({ native, receipts,
    createBackend: {} as CreateAgentDeps['createBackend'], registry: {} as CreateAgentDeps['registry'],
    externalResume: async () => { throw Error('unexpected external resume') }, watchNewPane: async () => {},
    announceSession: () => {}, attach: () => {}, prepareApiTools: () => {},
    hookPort: 19473, hooksDisabled: false, installOpencodePlugin: async () => true,
    gridLaunchMachine: () => ({}) as never, buildGridLaunch: async () => { throw Error('unexpected grid') },
    terminalHintMachineName: () => 'Fixture', blocksFolder: () => false, gridSetup: () => null, privateGridName: async () => null,
    dshLaunch: { launch: async () => { throw Error('unexpected DSH') }, materialize: async () => { throw Error('unexpected DSH') } },
    syncProfileHome: async () => [],
  })
  const prepareCreate: typeof creator.prepare = async (...given) => {
    const ready = await creator.prepare(...given)
    return ready.ok ? { ...ready, dispatch: () => { claimed(); return ready.dispatch() } } : ready
  }
  const requests = createLaunchRequests({ receipts, createAgent: () => creator, prepareCreate,
    forkAgent: () => null, resumeAgent: () => null, restartAgent: () => null,
    byAgent: () => pending, stoppedAgent: () => undefined, toProject: async () => ({ agentId: pending.agentId }) as never, modelTarget: async () => null,
    workspaces: () => null })
  stop = requests.stop
  return { requests, receipts, native }
}

it.each([[true, 'alone'], [false, 'alone'], [true, 'as another Codex writes config.toml']] as const)('completes native Codex preparation before its dispatch claim with saved local authority %s, %s', async (local, beside) => {
  const { projectsRoot } = await import('../../lib/projectFolder.js')
  const cwd = join(projectsRoot(), 'workspace'); mkdirSync(cwd, { recursive: true })
  const config = join(process.env.CODEX_HOME!, 'config.toml')
  let written = false
  if (beside !== 'alone') flushing = () => {
    if (written) return
    written = true
    writeFileSync(`${config}.codex`, `${readFileSync(config, 'utf8')}\n[tui.model_availability_nux]\n"gpt" = 1\n`); renameSync(`${config}.codex`, config)
  }
  const pending = { agentId: 'fixture-agent', engine: 'codex', cwd, sessionId: '', runtimes: [] } as unknown as RegisteredSession
  spawn.mockImplementation(async (options: { current(): boolean; argv(attempt: number): string[] }) => {
    expect(options.current()).toBe(true)
    expect(readFileSync(config, 'utf8').includes('trust_level = "trusted"')).toBe(local)
    expect(options.argv(1).join(' ')).toContain('original prompt')
    expect(readFileSync(config, 'utf8').includes('[tui.model_availability_nux]')).toBe(beside !== 'alone')
    expect(readFileSync(join(process.env.CODEX_HOME!, 'hooks.json'), 'utf8')).toContain('notify.mjs')
    return { ok: true, pending, spawned: { runtime: { backend: 'tmux', paneId: '%fixture' } } }
  })
  const { requests } = await composition(pending)
  const replies: Record<string, unknown>[] = []
  const input = { creationId: 'native_trust_fixture_1', engine: 'codex', cwd, bypassPermission: false, prompt: 'original prompt' }
  await requests.create(input, { local }, result => { replies.push(result) })
  // Past five seconds the receipt answers pending while the same preparation goes on (agentCreationReceipt.ts runIntent), as it
  // did in those runs; the client then asks what became of it.
  const status = async () => {
    let answer: Record<string, unknown> = {}
    await requests.createStatus({ creationId: input.creationId }, { local }, reply => { answer = reply })
    return answer
  }
  const settled = await vi.waitFor(async () => {
    const answer = await status()
    expect(answer.state).not.toBe('pending')
    return answer
  }, { timeout: 40_000, interval: 200 })
  expect(settled).toMatchObject({ state: 'created' })
  await vi.waitFor(() => expect(['created', 'pending']).toContain(replies[0]?.state))
  expect(spawn).toHaveBeenCalledOnce()
  await requests.create(input, { local: !local }, result => { replies.push(result) })
  await vi.waitFor(() => expect(replies[1]).toMatchObject({ state: 'created' }))
  expect(spawn).toHaveBeenCalledOnce()
  expect(readFileSync(config, 'utf8').includes('trust_level = "trusted"')).toBe(local)
}, 90_000) // Cold, this file's imports alone took up to 22.6 s in those runs.

// Thirty Codex created at once write one config.toml: one whose settings changed once its request was claimed was refused
// there, and never started (#6146). It opens its pane; the guard in it holds the engine, and the request starts it again.
it.each(['config.toml', 'the executable', 'nothing'] as const)('starts a claimed Codex once, %s changed before its pane opened', async (what) => {
  const { nativeLaunchGuard } = await import('../../engines/kit/nativeLaunchGuard.js')
  const { guardHold } = await import('../../lib/restoreAgents.js')
  const { createRestoreLaunch } = await import('./restoreLaunch.js')
  const { projectsRoot } = await import('../../lib/projectFolder.js')
  const cwd = join(projectsRoot(), 'workspace'); mkdirSync(cwd, { recursive: true })
  const rows: RegisteredSession[] = [], panes: string[] = []
  const pending = { agentId: 'fixture-agent', engine: 'codex', cwd, sessionId: '', runtimes: [] } as unknown as RegisteredSession
  const { requests, receipts, native } = await composition(pending, () => {
    if (what === 'config.toml') appendFileSync(join(process.env.CODEX_HOME!, 'config.toml'), '\n[projects."/fixture/other"]\ntrust_level = "trusted"\n')
    if (what === 'the executable') appendFileSync(join(root, 'bin', 'codex'), '# another version\n')
  })
  spawn.mockImplementation(async (options: { current(): boolean; argv(attempt: number): string[]; nativeToken: string; creationId: string }) => {
    if (!options.current()) return { ok: false, error: 'SPAWN_FAILED', detail: 'refused' }
    expect(options.argv(1).join(' ')).toContain('original prompt')
    // The guard this argv carries, run as the pane's shell runs it.
    const inspected = await native.mock.results[0]!.value
    const launch = { ...inspected.launch, ready: () => true }
    panes.push(execFileSync('/bin/sh', ['-c', `${nativeLaunchGuard(launch, process.execPath, 'printf held; exit 0')}printf engine`], { encoding: 'utf8' }))
    rows.push({ ...pending, creationId: options.creationId, launch: { state: 'starting', nativeToken: options.nativeToken } })
    return { ok: true, pending, spawned: { runtime: { backend: 'tmux', paneId: '%fixture' } } }
  })
  const input = { creationId: 'native_claimed_fixture_1', engine: 'codex', cwd, bypassPermission: false, prompt: 'original prompt' }
  await requests.create(input, { local: true }, () => {})
  await vi.waitFor(async () => {
    let answer: Record<string, unknown> = {}
    await requests.createStatus({ creationId: input.creationId }, { local: true }, reply => { answer = reply })
    expect(answer).toMatchObject({ state: 'created' })
  }, { timeout: 40_000, interval: 200 })
  expect(panes).toEqual([what === 'nothing' ? 'engine' : 'held'])
  expect(rows).toHaveLength(1)
  if (what === 'nothing') return
  // What its watcher makes of the held pane (newPane.ts), and what the pass that starts it again launches: the task, once.
  const row = rows[0]!, launch = vi.fn(() => ({}) as never)
  row.launch = guardHold(row, (row.launch as { nativeToken: string }).nativeToken)
  expect(row.launch).toMatchObject({ state: 'held', startsAgain: true })
  await createRestoreLaunch({ checkFolder: async () => 'ok' as never, relaunchOverrides: async () => ({ ok: true, overrides: { env: {}, extraArgs: [], clearEnv: [] } }),
    downgradedPermission: async () => ({}), prepareSessionResume: async () => {}, askRunning: async () => null, refreshGridWebSearch: () => {}, launch, receipts,
  })(row, { current: () => true })
  expect(launch).toHaveBeenCalledExactlyOnceWith(row, expect.objectContaining({ agentId: 'fixture-agent', firstPrompt: 'original prompt' }), expect.anything(), expect.anything())
}, 90_000)
