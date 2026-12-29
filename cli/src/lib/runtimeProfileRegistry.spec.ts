import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createRuntimeProfiles, type RuntimeProfilesDeps } from '../core/engines/runtimeProfiles.js'
import { runtime as claudeRuntime } from '../engines/claude/runtimeProfile.js'
import { RuntimeProfileState } from './runtimeProfileState.js'
import { engineNow, loadEngine } from '../engines/inProcess.js'
import type { InlineRuntimeContext } from '../engines/facets/inlineRuntime.js'

vi.mock('./bootId.js', async real => ({ ...await real<object>(), currentBootId: () => 'fixture-boot' }))
vi.mock('../engines/inProcess.js', async real => ({ ...await real<object>(), engineNow: vi.fn(), loadEngine: vi.fn() }))

let root: string | undefined
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllEnvs()
  if (root) rmSync(root, { recursive: true, force: true })
})

it('fences deferred config, staged history and detached pane observations against Registry.register replacements', async () => {
  root = mkdtempSync(join(tmpdir(), 'profile-registry-'))
  vi.stubEnv('ADAPTER_DATA_DIR', root)
  vi.stubEnv('CLAUDE_PROJECTS_DIR', root)
  vi.resetModules()
  const { registry } = await import('./registry.js')
  registry.load()
  const input = { engine: 'hermes' as const, sessionId: '20261009_060000_abc123', tmuxPane: '%81', cwd: root,
    hermesHome: join(root, 'first') }
  ;(await registry.openProcessAgent({ ...input, processIdentity: { pid: 7001, executable: 'hermes', startMarker: 'fixture' } }))
  const old = (await registry.register(input))!.entry
  let finish!: (effort: string) => void
  const configuredEffort = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
  const pane = vi.fn(({ state }) => { state.model = 'from-pane' })
  const profiles = new RuntimeProfileState(() => ({ ...claudeRuntime, configuredEffort, pane }), id => registry.resolve(id))
  profiles.hydrate(old, [])
  profiles.confirmEffort(old.sessionId, 'high')
  const before = profiles.getState(old.sessionId)
  const pending = profiles.ingestConfig(old), staged = profiles.beginHydrate(old)
  staged.ingest(JSON.stringify({ type: 'assistant', version: '9.9.9', message: { model: 'claude-opus-5' } }))
  const current = (await registry.register({ ...input, hermesHome: join(root, 'second') }))!.entry
  expect(current).not.toBe(old)
  expect(current.agentId).toBe(old.agentId)
  expect(old.hermesHome).toBe(input.hermesHome)
  finish('low')
  expect(await pending).toBe(false)
  expect(profiles.getState(old.sessionId)).toEqual(before)
  const install = vi.fn(() => true)
  expect(staged.commitWith!(install)).toBe(false)
  expect(install).not.toHaveBeenCalled()
  profiles.hydrate(old, [])
  expect(profiles.ingest(old, JSON.stringify({ type: 'assistant', message: { model: 'stale' } }))).toBe(false)
  expect(profiles.ingestPane(old, 'stale pane')).toBe(false)
  expect(await profiles.ingestConfig(old)).toBe(false)
  expect(pane).not.toHaveBeenCalled()
  expect(configuredEffort).toHaveBeenCalledOnce()
  expect(profiles.getState(old.sessionId)).toEqual(before)
  profiles.ingestPane(current, 'current pane', true)
  expect(pane).toHaveBeenCalledOnce()
  expect(profiles.getState(current.sessionId).model).toBe('from-pane')
  profiles.forget(old.sessionId)
})

it('drops an optional config refresh queued by a row replaced before the refresh starts', async () => {
  root = mkdtempSync(join(tmpdir(), 'profile-registry-'))
  vi.stubEnv('ADAPTER_DATA_DIR', root)
  vi.stubEnv('CLAUDE_PROJECTS_DIR', root)
  vi.resetModules()
  const { registry } = await import('./registry.js')
  registry.load()
  const input = { engine: 'hermes' as const, sessionId: '20261009_060001_abc123', tmuxPane: '%82', cwd: root,
    hermesHome: join(root, 'first') }
  ;(await registry.openProcessAgent({ ...input, processIdentity: { pid: 7002, executable: 'hermes', startMarker: 'fixture' } }))
  const old = (await registry.register(input))!.entry
  const config = vi.fn(async () => true)
  const reader = { engine: 'hermes', target: () => null, config,
    pane: ({ state, refreshConfig }: InlineRuntimeContext) => { state.model = 'observed'; refreshConfig() } }
  const module = { createRuntimeProfileReader: () => reader }
  vi.mocked(engineNow).mockReturnValue(module as never)
  vi.mocked(loadEngine).mockResolvedValue(module as never)
  const profiles = new RuntimeProfileState(() => undefined, id => registry.resolve(id))
  // Registry publication yields, so hold this refresh until its replacement has committed.
  let refresh!: () => void
  const queue = vi.spyOn(globalThis, 'queueMicrotask').mockImplementationOnce(callback => { refresh = callback })
  profiles.ingestPane(old, 'old pane', true)
  queue.mockRestore()
  expect(refresh).toBeTypeOf('function')
  const current = (await registry.register({ ...input, hermesHome: join(root, 'second') }))!.entry
  expect(current).not.toBe(old)
  refresh()
  await Promise.resolve()
  expect(config).not.toHaveBeenCalled()
  expect(loadEngine).not.toHaveBeenCalled()
  profiles.forget(old.sessionId)
})

// A pass saved every row it saw until #5674, and that was what stored a version written on one.
it.each(['inline', 'worker'] as const)('a version read %s is in the saved registry with no pass and no other save', async where => {
  root = mkdtempSync(join(tmpdir(), 'profile-registry-'))
  vi.stubEnv('ADAPTER_DATA_DIR', root)
  vi.stubEnv('CLAUDE_PROJECTS_DIR', root)
  vi.resetModules()
  const { registry } = await import('./registry.js')
  registry.load()
  const opened = await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%83', cwd: root,
    processIdentity: { pid: 7003, executable: 'claude', startMarker: 'fixture' } })
  const row = registry.byAgent(opened!.entry.agentId)!
  row.sessionId = 'bound-session'
  await registry.flush()
  const saved = () => (JSON.parse(readFileSync(join(root!, 'registry.json'), 'utf8')) as Array<{ cliVersion: string | null }>)[0]!.cliVersion
  expect(saved()).toBeNull()
  // As core/main.ts composes it.
  const profiles = createRuntimeProfiles({ local: new RuntimeProfileState(() => claudeRuntime, id => registry.resolve(id)),
    handles: () => where === 'worker', resolve: id => registry.resolve(id), saveVersion: () => registry.saveVersion(),
    transport: { read: async (_engine, context) => ({ state: context.state, cliVersion: '2.1.300', control: null, selectedModel: null,
      supportsControl: true }), connected: () => {}, disconnected: () => {} } } as RuntimeProfilesDeps)
  if (where === 'worker') await profiles.ingestPane(row, 'a pane')
  else profiles.ingest(row, JSON.stringify({ type: 'assistant', version: '2.1.300' }))
  await vi.waitFor(() => expect(saved()).toBe('2.1.300'))
  profiles.stop()
  await registry.flush({ exiting: true })
})
