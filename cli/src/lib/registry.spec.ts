import { releaseRegistryEngine, removeRegistryAgent, removeRegistrySession, unbindRegistrySession } from '../testing/registryFixtures.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { performance } from 'node:perf_hooks'
import { isDeepStrictEqual } from 'node:util'
import { join } from 'path'
import { processLockIdentity, processStartMarker } from './processLiveness.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'
import type { AgentEngine } from '../engines/types.js'
import type { ProcessIdentity, RegisteredSession, RegisterInput } from './registry.js'

const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original))
// No test here means the write deadline to pass: how fast this machine writes the registry never fails them.
beforeEach(() => { deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS) })

let dataDir = ''
const registryInstances = new Set<typeof import('./registry.js')['registry']>()
async function settleRegistries() {
  for (const registry of registryInstances) await registry.flush({ exiting: true }).catch(() => {})
  registryInstances.clear()
}

const processIdentity = (pid: number) => ({
  pid,
  executable: 'claude',
  startMarker: `Mon Aug 10 10:00:${String(pid % 60).padStart(2, '0')} 2026`,
})

function writeLegacyStateFile(path: string, value: string): void {
  writeFileSync(path, value, { mode: 0o644 })
  chmodSync(path, 0o644)
}

async function registerProcess(
  registry: {
    byPaneEngine: (pane: string, engine: AgentEngine) => RegisteredSession | undefined
    openProcessAgent: (input: {
      agentId?: string
      engine: AgentEngine
      tmuxPane: string
      cwd?: string | null
      processIdentity: ProcessIdentity
    }) => unknown
    register: (input: RegisterInput) => Promise<{
      entry: RegisteredSession
      isNew: boolean
      evicted: string | null
      rebound: string | null
      orphaned: { agentId: string; sessionId: string } | null
    } | null>

  },
  input: RegisterInput,
) {
  const pane = String(input.tmuxPane ?? '')
  const engine = input.engine ?? 'claude'
  if (pane && !registry.byPaneEngine(pane, engine)) {
    ;(await registry.openProcessAgent({
      agentId: input.launcherId,
      engine,
      tmuxPane: pane,
      cwd: input.cwd,
      processIdentity: processIdentity(100 + Number(pane.slice(1) || 0)),
    }))
  }
  return (await registry.register(input))
}

async function loadRegistryModule() {
  vi.resetModules()
  process.env.ADAPTER_DATA_DIR = dataDir
  process.env.CLAUDE_PROJECTS_DIR = dataDir
  process.env.CODEX_HOME = dataDir
  process.env.CURSOR_HOME = dataDir
  const loaded = await import('./registry.js')
  registryInstances.add(loaded.registry)
  return loaded
}

/** Advance only the bounded lock wait, with no wall-clock sleep or blocked event loop. */
function pausesTake(taken: (asked: number) => number): void {
  let elapsed = 0
  const began = performance.now()
  vi.spyOn(performance, 'now').mockImplementation(() => began + elapsed)
  const held = vi.mocked(setTimeout).getMockImplementation() as
    (callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => ReturnType<typeof setTimeout>
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (ms !== undefined && ms > 0 && ms <= 20) {
      elapsed += taken(ms)
      vi.setSystemTime(Date.now() + taken(ms))
      return held(callback, 0, ...args)
    }
    return held(callback, ms, ...args)
  }) as typeof setTimeout)
}

describe('registry remote display names', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    dataDir = mkdtempSync(join(tmpdir(), 'adapter-registry-'))
  })

  afterEach(async () => {
    await settleRegistries()
    vi.restoreAllMocks()
    vi.useRealTimers()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })

  // Every OpenClaw key starts `agent:main:`, so every OpenClaw agent found in a pane was `<folder> · agen` (E2E 2026-11-10).
  it('names an OpenClaw agent found in a pane by its key, never by the prefix every key shares', async () => {
    const { projectDisplayName } = await loadRegistryModule()
    const found = (sessionId: string) => ({ agentId: 'a-oc', sessionId, engine: 'openclaw', cwd: '/root/e2e-proj', runtimes: [] }) as unknown as RegisteredSession
    expect(projectDisplayName(found('agent:main:main'))).toBe('e2e-proj · main')
    expect(projectDisplayName(found('agent:main:e2e-plain'))).toBe('e2e-proj · e2e-plain')
    expect(projectDisplayName(found('agent:main:tui-22b7208d-0497-4da6-9439-d29689321c48'))).toBe('e2e-proj · tui-22b7208d')
  })

  // tmux takes an APC string as a pane's title, and Claude Code's kitty graphics query named a guest's harness
  // "Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA" (2026-10-22). tmux.ts no longer reads one as a title; one a registry already
  // stored is not a name either.
  it('never names a harness with a kitty graphics query, one stored before included', async () => {
    const query = 'Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA'
    const transcriptPath = join(dataDir, 'session-1.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    let { registry, projectDisplayName, titleDisplayName } = await loadRegistryModule()
    expect(titleDisplayName(query)).toBeNull()
    expect(titleDisplayName('✳ Fix the login test')).toBe('Fix the login test')
    registry.load()
    const registered = (await registerProcess(registry, { launcherId: 'h1', sessionId: 'session-1', transcriptPath, tmuxPane: '%1', cwd: '/tmp/demo' }))
    const named = projectDisplayName(registered!.entry)
    registry.updateTitle('session-1', query)
    expect(projectDisplayName(registry.bySession('session-1')!)).toBe(named)
    // Written by a daemon before the fix.
    const file = join(dataDir, 'registry.json')
    const rows = JSON.parse(readFileSync(file, 'utf-8')) as Array<Record<string, unknown>>
    rows[0].title = query
    writeFileSync(file, JSON.stringify(rows))
    await registry.flush()
    ;({ registry, projectDisplayName } = await loadRegistryModule())
    registry.load()
    expect(projectDisplayName(registry.bySession('session-1')!)).toBe(named)
    registry.updateTitle('session-1', '✳ Fix the login test')
    expect(projectDisplayName(registry.bySession('session-1')!)).toBe('Fix the login test')
  })

  // Task #2920: the agent frame says which names a person chose, so Desktop can send those on and never an
  // engine's session title.
  it('says a name was chosen by a person only for a rename, and keeps saying so after a restart', async () => {
    const transcriptPath = join(dataDir, 'session-1.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    let { registry, isNameChosen } = await loadRegistryModule()
    registry.load()
    const registered = (await registerProcess(registry, { launcherId: 'h1', sessionId: 'session-1', transcriptPath, tmuxPane: '%1', cwd: '/tmp/demo' }))
    // Nobody renamed it: its name is the engine's session title or the name it was created with.
    registered!.entry.title = 'cd /Users/macbookpro/projects/lamp'
    expect(isNameChosen(registered!.entry)).toBe(false)
    registered!.entry.defaultName = 'Builder'
    expect(isNameChosen(registered!.entry)).toBe(false)
    ;(await registry.rename('session-1', 'Release notes'))
    expect(isNameChosen(registry.bySession('session-1')!)).toBe(true)

    // A new process of the daemon reads the names file.
    await registry.flush()
    ;({ registry, isNameChosen } = await loadRegistryModule())
    registry.load()
    expect(isNameChosen(registry.bySession('session-1')!)).toBe(true)
  })

  it('persists renamed display names independently from session removal', async () => {
    const transcriptPath = join(dataDir, 'session-1.jsonl')
    writeFileSync(transcriptPath, '{}\n')

    const { registry, projectDisplayName } = await loadRegistryModule()
    registry.load()
    const registered = (await registerProcess(registry, { launcherId: 'h1', sessionId: 'session-1', transcriptPath, tmuxPane: '%1', cwd: '/tmp/demo' }))
    expect(registered?.entry).toBeTruthy()
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toMatchObject([
      { sessionId: 'session-1', transcriptPath },
    ])

    const renamed = (await registry.rename('session-1', 'Production API'))
    expect(renamed).toBeTruthy()
    expect(projectDisplayName(registered!.entry)).toBe('Production API')

    await registry.flush()
    const persisted = JSON.parse(readFileSync(join(dataDir, 'agent-names.json'), 'utf-8')) as Record<string, string>
    expect(persisted).toEqual({ 'session-1': 'Production API' })

    ;(await removeRegistrySession(registry, 'session-1'))
    await registry.flush()
    expect(registry.get('session-1')).toBeUndefined()
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toEqual([])
    expect(JSON.parse(readFileSync(join(dataDir, 'agent-names.json'), 'utf-8'))).toEqual({ 'session-1': 'Production API' })
  })

  it('loads persisted names for active sessions', async () => {
    const transcriptPath = join(dataDir, 'session-2.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    chmodSync(dataDir, 0o755)
    writeLegacyStateFile(join(dataDir, 'agent-names.json'), JSON.stringify({ 'session-2': 'Research box' }))
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([{
      launcherId: 'h1',
      sessionId: 'session-2',
      transcriptPath,
      projectDir: 'tmp-demo',
      cwd: '/tmp/demo',
      tmuxPane: '%2',
      source: null,
      title: null,
      model: null,
      registeredAt: 1,
      updatedAt: 1,
    }]))

    const { registry, projectDisplayName } = await loadRegistryModule()
    registry.load()
    const session = registry.get('session-2')
    expect(session).toBeTruthy()
    expect(session?.engine).toBe('claude')
    expect(projectDisplayName(session!)).toBe('Research box')
    await registry.flush()
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))[0]).toMatchObject({
      sessionId: 'session-2',
      engine: 'claude',
      tmuxPane: '%2',
    })
    expect(statSync(dataDir).mode & 0o777).toBe(0o700)
    expect(statSync(join(dataDir, 'agent-names.json')).mode & 0o777).toBe(0o600)
    expect(statSync(join(dataDir, 'registry.json')).mode & 0o777).toBe(0o600)
  })

  it('retries an inherited name on the next save after its observational write fails', async () => {
    const transcriptPath = join(dataDir, 'session-1.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, { launcherId: 'h1', sessionId: 'session-1', transcriptPath, tmuxPane: '%1', cwd: '/tmp/demo' }))
    await registry.rename('session-1', 'Chosen name')
    // An inherited name has no request to acknowledge; keep it for the next observation save.
    rmSync(join(dataDir, 'agent-names.json'))
    mkdirSync(join(dataDir, 'agent-names.json'))
    registry.inheritName('session-1', 'session-2')
    await expect(registry.flush()).rejects.toThrow('name storage write failed')
    expect(error.mock.calls.some(([line]) => String(line).includes('save names failed'))).toBe(true)
    // Room again: the next save of anything writes the names too, with no second rename.
    rmSync(join(dataDir, 'agent-names.json'), { recursive: true, force: true })
    ;(await removeRegistrySession(registry, 'session-1'))
    await registry.flush()
    expect(JSON.parse(readFileSync(join(dataDir, 'agent-names.json'), 'utf-8'))).toEqual({ 'session-1': 'Chosen name', 'session-2': 'Chosen name' })
    error.mockRestore()
  })

  it('auto-follows the tmux pane title until renamed, then the manual name stays fixed', async () => {
    const transcriptPath = join(dataDir, 'session-title.jsonl')
    writeFileSync(transcriptPath, '{}\n')

    const { registry, projectDisplayName } = await loadRegistryModule()
    registry.load()
    const registered = (await registerProcess(registry, {
      launcherId: 'h1',
      sessionId: 'session-title',
      transcriptPath,
      tmuxPane: '%7',
      cwd: '/tmp/demo',
      title: '📋 ✳ Clarify assistant identity',
    }))
    expect(registered?.entry).toBeTruthy()
    expect(registered?.entry.title).toBe('Clarify assistant identity')
    // Un-renamed: display auto-follows the tmux title.
    expect(projectDisplayName(registered!.entry)).toBe('Clarify assistant identity')

    const updated = registry.updateTitle('session-title', '🧪 — * Ship settings page')
    expect(updated?.title).toBe('Ship settings page')
    expect(projectDisplayName(updated!)).toBe('Ship settings page')

    // After a manual rename the override wins and is FIXED — it must NOT drift back to the title.
    ;(await registry.rename('session-title', 'Manual name'))
    expect(projectDisplayName(updated!)).toBe('Manual name')

    // A later tmux-title change (Claude rewrites it to the latest topic) does not move the display name.
    const retitled = registry.updateTitle('session-title', '⚡ New convo topic')
    expect(retitled?.title).toBe('New convo topic') // internal title still tracked
    expect(projectDisplayName(retitled!)).toBe('Manual name') // display stays fixed
  })

  it('refuses a pane title that is only the machine\'s own name', async () => {
    // Hermes titles its terminal with the hostname and leaves it there. Adopted as a name, every
    // hermes agent on this machine is called the same thing — which is strictly worse than the
    // folder-and-session default it displaced.
    const { hostname } = await import('node:os')
    const transcriptPath = join(dataDir, 'session-host.jsonl')
    writeFileSync(transcriptPath, '{}\n')

    const { registry, projectDisplayName } = await loadRegistryModule()
    registry.load()
    const registered = (await registerProcess(registry, {
      launcherId: 'h9',
      sessionId: 'session-host',
      transcriptPath,
      tmuxPane: '%9',
      cwd: '/tmp/demo',
      title: hostname(),
    }))
    expect(registered?.entry.title).toBeNull()
    expect(projectDisplayName(registered!.entry)).toBe('demo \u00b7 sess')

    // The short form is the same machine wearing another name.
    expect(registry.updateTitle('session-host', hostname().split('.')[0])?.title).toBeNull()
    // Anything that is genuinely about the conversation still lands.
    expect(registry.updateTitle('session-host', 'Ship settings page')?.title).toBe('Ship settings page')
  })

  it('refuses every name the machine has had while the daemon ran, not only the one it started with', async () => {
    // A laptop's name follows its network, and tmux titles each new pane with the name of the moment.
    // Read once at start, a pane made after the machine was renamed gave its agent the machine's name.
    const hostFile = join(dataDir, 'hostname')
    writeFileSync(hostFile, 'laptop-one.lan')
    process.env.HARNESSD_TEST_HOSTNAME_FILE = hostFile
    try {
      const transcriptPath = join(dataDir, 'session-roam.jsonl')
      writeFileSync(transcriptPath, '{}\n')
      const { registry, projectDisplayName } = await loadRegistryModule()
      const { machineNames } = await import('./machineNames.js')
      registry.load()
      const registered = (await registerProcess(registry, {
        launcherId: 'h8', sessionId: 'session-roam', transcriptPath, tmuxPane: '%8', cwd: '/tmp/demo', title: 'laptop-one.lan',
      }))
      expect(registered?.entry.title).toBeNull()

      // The machine joins another network; the title sweep reads its name again.
      writeFileSync(hostFile, 'laptop-two.local')
      machineNames.observe()
      expect(registry.updateTitle('session-roam', 'laptop-two.local')?.title).toBeNull()
      expect(registry.updateTitle('session-roam', 'laptop-two')?.title).toBeNull()
      // A pane made under the old name keeps it.
      expect(registry.updateTitle('session-roam', 'laptop-one.lan')?.title).toBeNull()
      expect(registry.updateTitle('session-roam', 'Ship settings page')?.title).toBe('Ship settings page')

      // A title taken before the machine had that name stops showing once it has it.
      const retitled = registry.updateTitle('session-roam', 'laptop-three.lan')!
      expect(projectDisplayName(retitled)).toBe('laptop-three.lan')
      writeFileSync(hostFile, 'laptop-three.lan')
      machineNames.observe()
      expect(projectDisplayName(retitled)).toBe('demo · sess')
    } finally {
      delete process.env.HARNESSD_TEST_HOSTNAME_FILE
    }
  })

  it('only adds or updates agent-names.json entries', async () => {
    const transcriptPath = join(dataDir, 'session-3.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    writeLegacyStateFile(join(dataDir, 'agent-names.json'), JSON.stringify({ old: 'Keep me' }))

    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, { launcherId: 'h1', sessionId: 'session-3', transcriptPath, tmuxPane: '%3', cwd: '/tmp/demo' }))
    ;(await registry.rename('session-3', 'New name'))

    await registry.flush()
    expect(JSON.parse(readFileSync(join(dataDir, 'agent-names.json'), 'utf-8'))).toEqual({
      old: 'Keep me',
      'session-3': 'New name',
    })
  })

  it('persists Codex engine metadata and moves a malformed v2 row aside for operator recovery', async () => {
    const sessionsDir = join(dataDir, 'sessions')
    const transcriptPath = join(sessionsDir, 'codex-session.jsonl')
    mkdirSync(sessionsDir)
    writeFileSync(transcriptPath, JSON.stringify({ type: 'session_meta', payload: { id: 'codex-session', cwd: '/tmp/codex', source: 'cli' } }) + '\n')

    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, {
      launcherId: 'h1',
      engine: 'codex',
      sessionId: 'codex-session',
      transcriptPath,
      tmuxPane: '%4',
      cwd: '/tmp/codex',
    }))
    const valid = registry.get('codex-session')
    expect(valid?.engine).toBe('codex')

    const persisted = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))
    persisted.push({
      ...persisted[0],
      sessionId: 'invalid-session',
      tmuxPane: 'not-a-pane',
      runtimes: [{ backend: 'tmux', paneId: 'not-a-pane' }],
    })
    const malformed = JSON.stringify(persisted)
    writeFileSync(join(dataDir, 'registry.json'), malformed)

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    registry.load()
    expect(registry.list()).toEqual([])
    expect(registry.get('invalid-session')).toBeUndefined()
    // Kept byte for byte beside the registry, which starts empty and can be written again.
    const aside = readdirSync(dataDir).filter((name) => name.startsWith('registry.json.corrupt-'))
    expect(aside).toHaveLength(1)
    expect(readFileSync(join(dataDir, aside[0]), 'utf-8')).toBe(malformed)
    expect(existsSync(join(dataDir, 'registry.json'))).toBe(false)
    error.mockRestore()
  })

  it('migrates legacy tmux rows additively without changing agent identity or binding', async () => {
    const transcriptPath = join(dataDir, 'legacy.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([{
      agentId: 'stable-agent',
      sessionId: 'legacy-session',
      engine: 'claude',
      transcriptPath,
      projectDir: 'demo',
      cwd: '/tmp/demo',
      tmuxPane: '%17',
      processIdentity: processIdentity(317),
      registeredAt: 10,
      updatedAt: 20,
    }]))

    const { registry } = await loadRegistryModule()
    registry.load()
    expect(registry.get('legacy-session')).toMatchObject({
      agentId: 'stable-agent',
      tmuxPane: '%17',
      runtimes: [{ backend: 'tmux', paneId: '%17' }],
      schemaVersion: 2,
      // Saved as `updatedAt` before the row's bookkeeping time was named for what it is.
      touchedAt: 20,
    })
    await registry.flush()
    const saved = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))[0]
    expect(saved).toMatchObject({
      agentId: 'stable-agent',
      tmuxPane: '%17',
      runtimes: [{ backend: 'tmux', paneId: '%17' }],
      touchedAt: 20,
    })
    expect(saved).not.toHaveProperty('updatedAt')
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.pre-v2.json'), 'utf8'))[0]).toMatchObject({
      agentId: 'stable-agent', sessionId: 'legacy-session', tmuxPane: '%17',
    })
    expect(statSync(join(dataDir, 'registry.pre-v2.json')).mode & 0o777).toBe(0o600)
  })

  it.each([
    ['truncated JSON', '[{"agentId":'],
    ['non-array root', '{"schemaVersion":2}'],
    ['empty legacy row', JSON.stringify([{}])],
    ['primitive legacy row', JSON.stringify([7])],
    ['legacy row without runtime', JSON.stringify([{ agentId: 'legacy-agent' }])],
  ])('moves %s aside byte-for-byte, starts empty, and goes on starting agents', async (_label, bytes) => {
    const file = join(dataDir, 'registry.json')
    writeLegacyStateFile(file, bytes)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { registry } = await loadRegistryModule()
    registry.load()
    const aside = readdirSync(dataDir).filter((name) => name.startsWith('registry.json.corrupt-'))
    expect(aside).toHaveLength(1)
    expect(readFileSync(join(dataDir, aside[0]), 'utf8')).toBe(bytes)
    expect(statSync(join(dataDir, aside[0])).mode & 0o777).toBe(0o600)
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/^\[registry\] registry .*; moved it aside to registry\.json\.corrupt-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z and started empty$/))
    ;(await registry.openProcessAgent({
      agentId: 'after-the-move',
      engine: 'claude',
      tmuxPane: '%88',
      processIdentity: processIdentity(888),
    }))
    expect(registry.list().map((s) => s.agentId)).toEqual(['after-the-move'])
    await registry.flush()
    expect(JSON.parse(readFileSync(file, 'utf8')).map((row: { agentId: string }) => row.agentId)).toEqual(['after-the-move'])
    error.mockRestore()
  })

  it.each([
    ['unknown row schema', JSON.stringify([{ schemaVersion: 99, agentId: 'future' }])],
    ['nonnumeric row schema', JSON.stringify([{ schemaVersion: '3', agentId: 'future' }])],
  ])('preserves a newer version\'s %s byte-for-byte and blocks later writes', async (_label, bytes) => {
    const file = join(dataDir, 'registry.json')
    writeLegacyStateFile(file, bytes)
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({
      agentId: 'must-not-write',
      engine: 'claude',
      tmuxPane: '%88',
      processIdentity: processIdentity(888),
    }))
    expect(readFileSync(file, 'utf8')).toBe(bytes)
    expect(registry.list()).toEqual([])
  })

  it('rejects a group-writable registry without tightening or overwriting it', async () => {
    const file = join(dataDir, 'registry.json')
    const bytes = '[]'
    writeFileSync(file, bytes, { mode: 0o600 })
    chmodSync(file, 0o660)

    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({
      agentId: 'must-not-write',
      engine: 'claude',
      tmuxPane: '%89',
      processIdentity: processIdentity(889),
    }))

    expect(readFileSync(file, 'utf8')).toBe(bytes)
    expect(statSync(file).mode & 0o777).toBe(0o660)
    expect(registry.list()).toEqual([])
  })

  it('merges a daemon-down writer committed after load instead of overwriting it', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({
      agentId: 'daemon-agent', engine: 'claude', tmuxPane: '%31', processIdentity: processIdentity(831),
    }))
    const file = join(dataDir, 'registry.json')
    await registry.flush()
    const [daemonRow] = JSON.parse(readFileSync(file, 'utf8')) as Array<Record<string, unknown>>
    const external = {
      ...daemonRow,
      agentId: 'offline-agent',
      sessionId: '',
      tmuxPane: '%32',
      runtimes: [{ backend: 'tmux', paneId: '%32' }],
      primaryRuntimeKey: 'tmux\u0000%32',
      processIdentity: processIdentity(832),
    }
    writeFileSync(file, JSON.stringify([daemonRow, external]), { mode: 0o600 })

    registry.updateTitle('daemon-agent', 'updated by daemon')
    await registry.flush()

    expect(JSON.parse(readFileSync(file, 'utf8'))).toHaveLength(2)
    expect(registry.byAgent('offline-agent')?.processIdentity?.pid).toBe(832)
    expect(registry.byAgent('daemon-agent')?.title).toBe('updated by daemon')
  })

  it('reclaims a crashed lock whose PID has been reused by another process generation', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    await registry.flush()
    await vi.waitFor(() => expect(existsSync(join(dataDir, 'registry.json.lock'))).toBe(false))
    const lockDir = join(dataDir, 'registry.json.lock')
    mkdirSync(lockDir, { mode: 0o700 })
    writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({
      pid: process.pid,
      startMarker: '', generationMarker: `${processStartMarker(process.pid)}-earlier`,
      token: 'stale-owner',
    }), { mode: 0o600 })

    expect((await registry.openProcessAgent({
      agentId: 'after-reused-pid-lock',
      engine: 'claude',
      tmuxPane: '%33',
      processIdentity: processIdentity(833),
    }))?.entry.agentId).toBe('after-reused-pid-lock')
    expect(registry.byAgent('after-reused-pid-lock')).toBeTruthy()
  })

  it.each([['no owner file', null], ['an empty owner file', ''], ['an owner file naming no one', '{}']])(
    'reclaims an old lock with %s, and leaves a fresh one to its creator', async (_label, owner) => {
      const { registry } = await loadRegistryModule()
      registry.load()
      pausesTake((asked) => asked)
      await registry.flush()
    await vi.waitFor(() => expect(existsSync(join(dataDir, 'registry.json.lock'))).toBe(false))
    const lockDir = join(dataDir, 'registry.json.lock')
      const leave = (age: number) => {
        mkdirSync(lockDir, { mode: 0o700 })
        if (owner !== null) writeFileSync(join(lockDir, 'owner.json'), owner, { mode: 0o600 })
        const at = (Date.now() - age) / 1000
        if (owner !== null) utimesSync(join(lockDir, 'owner.json'), at, at)
        utimesSync(lockDir, at, at)
      }
      leave(60_000)
      expect((await registry.openProcessAgent({ agentId: 'after-ownerless-lock', engine: 'claude', tmuxPane: '%34',
        processIdentity: processIdentity(834) }))?.entry.agentId).toBe('after-ownerless-lock')
      await registry.flush()
      await vi.waitFor(() => expect(existsSync(lockDir)).toBe(false))
      leave(0)
      await expect(registry.openProcessAgent({ agentId: 'during-fresh-lock', engine: 'claude', tmuxPane: '%35', processIdentity: processIdentity(835) })).rejects.toThrow('lock is busy')
      expect(existsSync(lockDir)).toBe(true)   // its creator may be writing owner.json right now: never taken from it
      expect(readFileSync(join(dataDir, 'registry.json'), 'utf8')).not.toContain('during-fresh-lock')
      rmSync(lockDir, { recursive: true, force: true })
    })

  // The audit of 2026-11-12: every save read this process's own start for the lock's owner file. On a Mac that is `ps`,
  // run synchronously: 3.3 ms on the core's loop for each save, for a value that never changes while the process lives.
  it.skipIf(process.platform === 'win32')('reads its own start once, however many times it saves, and again only while it could not be read', async () => {
    const read = vi.fn().mockReturnValueOnce('').mockReturnValue('fixture-generation')
    vi.doMock('node:child_process', async original => {
      const child = await original<typeof import('node:child_process')>()
      return { ...child, execFileSync: ((command: string, args: string[], options: object) => {
        if (command === 'ps' && args.includes(String(process.pid)) && args.includes('lstart=')) return process.platform === 'linux' ? '' : read()
        return child.execFileSync(command, args, options)
      }) as typeof child.execFileSync }
    })
    vi.doMock('fs', async original => {
      const fs = await original<typeof import('fs')>()
      return { ...fs, readFileSync: ((...args: Parameters<typeof fs.readFileSync>) => {
        if (process.platform === 'linux' && String(args[0]) === `/proc/${process.pid}/stat`) return read() ? `1 (fixture) ${Array(19).fill('0').join(' ')} 1` : ''
        return fs.readFileSync(...args)
      }) as typeof fs.readFileSync }
    })
    try {
      const { registry } = await loadRegistryModule()
      registry.load()
      for (const index of [0, 1, 2, 3, 4]) {
        ;(await registry.openProcessAgent({ agentId: `saved-${index}`, engine: 'claude', tmuxPane: `%${40 + index}`, processIdentity: processIdentity(840 + index) }))
        await registry.flush()
      }
      expect(registry.byAgent('saved-4')).toBeTruthy()
      expect(read).toHaveBeenCalledTimes(2)
    } finally { vi.doUnmock('node:child_process'); vi.doUnmock('fs') }
  })

  it('bounds each live-lock attempt to 2 s on the clock, however long each pause really takes', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    await registry.flush()
    await vi.waitFor(() => expect(existsSync(join(dataDir, 'registry.json.lock'))).toBe(false))
    const lockDir = join(dataDir, 'registry.json.lock')
    mkdirSync(lockDir, { mode: 0o700 })
    writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({
      pid: process.pid, ...processLockIdentity(process.pid), token: 'live-holder',
    }), { mode: 0o600 })
    pausesTake((asked) => asked * 7.5)
    const started = Date.now()

    await expect(registry.openProcessAgent({ agentId: 'behind-a-live-lock', engine: 'claude', tmuxPane: '%36', processIdentity: processIdentity(836) })).rejects.toThrow('lock is busy')
    expect(Date.now() - started).toBeLessThanOrEqual(4_000 + 300)
    expect(readFileSync(join(lockDir, 'owner.json'), 'utf8')).toContain('live-holder')
    expect(existsSync(join(dataDir, 'registry.json'))
      && readFileSync(join(dataDir, 'registry.json'), 'utf8').includes('behind-a-live-lock')).toBe(false)
    rmSync(lockDir, { recursive: true, force: true })
  })

  it('deduplicates nested panes by process identity', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const identity = processIdentity(700)
    const outer = (await registry.openProcessAgent({
      agentId: 'nested-agent',
      engine: 'claude',
      tmuxPane: '%7',
      processIdentity: identity,
    }))
    const nested = (await registry.openProcessAgent({
      engine: 'claude',
      runtimes: [{ backend: 'tmux', paneId: '%8' }],
      processIdentity: identity,
    }))
    const other = (await registry.openProcessAgent({
      agentId: 'other-agent',
      engine: 'claude',
      runtimes: [{ backend: 'tmux', paneId: '%9' }],
      processIdentity: processIdentity(701),
    }))

    expect(nested?.entry.agentId).toBe(outer?.entry.agentId)
    expect(nested?.entry.runtimes).toHaveLength(2)
    expect(other?.entry.agentId).toBe('other-agent')
    expect(registry.list()).toHaveLength(2)
  })

  it('round-trips a ptyhost row and projects its pane', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({
      agentId: 'windows-agent',
      engine: 'claude',
      runtimes: [{ backend: 'ptyhost', instance: 'p1', paneId: '%2' }],
      processIdentity: processIdentity(702),
    }))

    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    const saved = reloaded.byAgent('windows-agent')!
    expect(saved.runtimes).toEqual([{ backend: 'ptyhost', instance: 'p1', paneId: '%2' }])
    expect(saved.primaryRuntimeKey).toBe('ptyhost\u0000p1\u0000%2')
    expect(saved.tmuxPane).toBe('%2')
  })

  it('drops a ptyhost runtime whose instance or pane is malformed', async () => {
    const { validTerminalRuntime } = await loadRegistryModule()
    expect(validTerminalRuntime({ backend: 'ptyhost', instance: 'p3', paneId: '%0' })).toBe(true)
    expect(validTerminalRuntime({ backend: 'ptyhost', instance: 'p12345', paneId: '%0' })).toBe(false)
    // A versioned host's: two builds of one protocol run side by side.
    expect(validTerminalRuntime({ backend: 'ptyhost', instance: 'p2-0.4.21-dev.win1', paneId: '%7' })).toBe(true)
    expect(validTerminalRuntime({ backend: 'ptyhost', instance: 'p2-h0123456789ab', paneId: '%7' })).toBe(true)
    expect(validTerminalRuntime({ backend: 'ptyhost', instance: 'p2-0.4.21/x', paneId: '%7' })).toBe(false)
    expect(validTerminalRuntime({ backend: 'ptyhost', instance: 'default', paneId: '%0' })).toBe(false)
    expect(validTerminalRuntime({ backend: 'ptyhost', paneId: '%0' })).toBe(false)
    expect(validTerminalRuntime({ backend: 'ptyhost', instance: 'p3', paneId: 'w1:p1' })).toBe(false)
  })

  it('drops runtimes a retired Herdr backend left on disk, and agents left with none', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'mixed', engine: 'claude', tmuxPane: '%40', processIdentity: processIdentity(940) }))
    await registry.flush()
    const [row] = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))
    const herdr = { backend: 'herdr', endpointId: 'herdr:default:abc', sessionName: 'default', terminalId: 'terminal-1', paneId: 'w1:p1' }
    const herdrKey = 'herdr\u0000herdr:default:abc\u0000w1:p1'
    const { tmuxPane: _pane, ...herdrOnly } = row
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify([
      { ...row, runtimes: [...row.runtimes, herdr], primaryRuntimeKey: herdrKey },
      { ...herdrOnly, agentId: 'herdr-only', sessionId: '', processIdentity: null, runtimes: [herdr], primaryRuntimeKey: herdrKey },
    ]), { mode: 0o600 })

    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()

    expect(reloaded.byAgent('mixed')?.runtimes).toEqual([{ backend: 'tmux', paneId: '%40' }])
    expect(reloaded.byAgent('mixed')?.primaryRuntimeKey).toBe('tmux\u0000%40')
    expect(reloaded.byAgent('herdr-only')).toBeUndefined()
    const persisted = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))
    expect(persisted.map((entry: { agentId: string }) => entry.agentId)).toEqual(['mixed'])
    expect(JSON.stringify(persisted)).not.toContain('herdr')
    // Still writable: nothing about the retired rows blocked the file.
    ;(await reloaded.openProcessAgent({ agentId: 'after', engine: 'claude', tmuxPane: '%41', processIdentity: processIdentity(941) }))
    await reloaded.flush()
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))).toHaveLength(2)
  })

  // Swarm v3 (task #4215): until then Harness itself started every Swarm agent in full mode, and an older Buddy in `buddy` or
  // `readOnlyAsk`; a relaunch reapplies a saved mode, so those agents kept skipping permissions after the fix.
  it('clears, once, the permission modes Harness forced on saved agents, and keeps the person\'s own', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'template', engine: 'claude', tmuxPane: '%50', processIdentity: processIdentity(950) }))
    await registry.flush()
    const [row] = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))
    const at = (agentId: string, pane: string, fields: Record<string, unknown>) => ({ ...row, agentId, sessionId: '', processIdentity: null,
      tmuxPane: pane, runtimes: [{ backend: 'tmux', paneId: pane }], primaryRuntimeKey: `tmux\u0000${pane}`, ...fields })
    const swarmSkill = { role: 'lead', key: 'swarm-lead' }
    const saved = [
      at('swarm-full', '%51', { swarmSkill, permissionMode: 'full', bypassPermission: true }),
      at('old-buddy', '%52', { swarmSkill: { role: 'buddy', key: 'swarm-buddy' }, permissionMode: 'buddy', bypassPermission: true }),
      at('old-codex-buddy', '%53', { permissionMode: 'readOnlyAsk', bypassPermission: true }),
      at('own-full', '%54', { permissionMode: 'full', bypassPermission: true }),
      at('swarm-ask', '%55', { swarmSkill, permissionMode: 'ask' }),
    ]
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify(saved), { mode: 0o600 })
    // As a machine upgrading from a build before the sweep: no marker yet.
    rmSync(join(dataDir, 'registry-own-modes'), { force: true })
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()

    for (const id of ['swarm-full', 'old-buddy', 'old-codex-buddy']) {
      expect(reloaded.byAgent(id)?.permissionMode, id).toBeUndefined()
      expect(reloaded.byAgent(id)?.bypassPermission, id).toBeUndefined()
    }
    expect([reloaded.byAgent('own-full')?.permissionMode, reloaded.byAgent('own-full')?.bypassPermission]).toEqual(['full', true])
    expect(reloaded.byAgent('swarm-ask')?.permissionMode).toBe('ask')
    await reloaded.flush()
    const persisted = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')) as Array<Record<string, unknown>>
    expect(persisted.find(entry => entry.agentId === 'swarm-full')).not.toHaveProperty('permissionMode')
    expect(persisted.find(entry => entry.agentId === 'swarm-full')).not.toHaveProperty('bypassPermission')

    // Once: full mode a person chooses for a Swarm agent afterwards is theirs, and a later load keeps it.
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify(persisted.map(entry => entry.agentId === 'swarm-full'
      ? { ...entry, permissionMode: 'full', bypassPermission: true } : entry)), { mode: 0o600 })
    const { registry: later } = await loadRegistryModule()
    later.load()
    expect([later.byAgent('swarm-full')?.permissionMode, later.byAgent('swarm-full')?.bypassPermission]).toEqual(['full', true])
  })

  // The Swarm was deleted on 2026-11-14; a row an older build saved may still name its role. One the Swarm started with no
  // mode comes back in Auto-approve (it had that mode since 2026-11-12), so neither discovery reading a pane Harness started
  // in full mode, nor a restart, decides its mode; a person's own agent keeps its own default, and a recorded mode stays.
  it('gives Auto-approve to a saved Claude Code or Codex agent the Swarm started with no mode, once, and keeps every other', async () => {
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'template', engine: 'claude', tmuxPane: '%60', processIdentity: processIdentity(960) }))
    await registry.flush()
    const [row] = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))
    const at = (agentId: string, pane: string, fields: Record<string, unknown>) => ({ ...row, agentId, sessionId: '', processIdentity: null,
      tmuxPane: pane, runtimes: [{ backend: 'tmux', paneId: pane }], primaryRuntimeKey: `tmux\u0000${pane}`, ...fields })
    const lead = { role: 'lead', key: 'swarm-lead' }, dev = { role: 'dev', key: 'swarm-dev' }
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify([
      at('pm', '%61', { swarmSkill: lead, startedBy: 'agent', bypassPermission: false }),
      at('codex-builder', '%62', { engine: 'codex', swarmSkill: dev, startedBy: 'agent' }),
      at('swarm-ask', '%63', { swarmSkill: dev, startedBy: 'agent', permissionMode: 'ask', bypassPermission: false }),
      at('own', '%64', { bypassPermission: false }),
      at('opencode-swarm', '%65', { engine: 'opencode', swarmSkill: dev, startedBy: 'agent' }),
      // A person's own agents attached to a Swarm: one they started, one another harness did.
      at('attached', '%66', { engine: 'codex', swarmSkill: dev }),
      at('attached-child', '%67', { swarmSkill: dev, startedBy: 'agent', parentAgentId: 'parent' }),
    ]), { mode: 0o600 })
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    const modeOf = (registered: typeof reloaded, id: string) => [registered.byAgent(id)?.permissionMode, registered.byAgent(id)?.bypassPermission]
    for (const id of ['pm', 'codex-builder']) expect(modeOf(reloaded, id), id).toEqual(['auto', true])
    expect(reloaded.byAgent('swarm-ask')?.permissionMode).toBe('ask')
    for (const id of ['own', 'opencode-swarm', 'attached', 'attached-child']) expect(reloaded.byAgent(id)?.permissionMode, id).toBeUndefined()
    const persisted = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')) as Array<Record<string, unknown>>
    expect(persisted.find(entry => entry.agentId === 'pm')).toMatchObject({ permissionMode: 'auto', bypassPermission: true })
    expect(persisted.filter(entry => 'swarmSkill' in entry)).toEqual([])
    // Once: with the role gone from the file, a mode its person later takes away stays away.
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify(persisted.map(entry => {
      if (entry.agentId !== 'pm') return entry
      const { permissionMode: _mode, ...rest } = entry
      return { ...rest, bypassPermission: false }
    })), { mode: 0o600 })
    const { registry: later } = await loadRegistryModule()
    later.load()
    expect(later.byAgent('pm')?.permissionMode).toBeUndefined()
    // A stopped one an older build saved comes back the same way when it is opened (lib/stoppedAgents.ts reads it so).
    expect(strictPersistedRow({ ...at('stopped', '%68', { swarmSkill: lead, startedBy: 'agent' }), active: false })).toMatchObject({ permissionMode: 'auto', bypassPermission: true })
  })

  it('marks the sweep done on a machine with no saved agents yet, so a later load changes nothing', async () => {
    rmSync(join(dataDir, 'registry.json'), { force: true })
    rmSync(join(dataDir, 'registry-own-modes'), { force: true })
    const { registry } = await loadRegistryModule()
    registry.load()
    expect(existsSync(join(dataDir, 'registry-own-modes'))).toBe(true)
  })

  it('repairs a Codex parent registry entry overwritten with a child rollout', async () => {
    const parentId = '019f7f1b-195d-70f2-861b-de5d54a3e141'
    const childId = '019f8dae-e5f4-7c11-90d1-600854063b2c'
    const sessionsDir = join(dataDir, 'sessions', '2026', '07', '23')
    mkdirSync(sessionsDir, { recursive: true })
    const parentPath = join(sessionsDir, `rollout-${parentId}.jsonl`)
    const childPath = join(sessionsDir, `rollout-${childId}.jsonl`)
    writeFileSync(parentPath, JSON.stringify({
      type: 'session_meta',
      payload: { id: parentId, cwd: '/fixture/work', source: 'cli' },
    }) + '\n')
    writeFileSync(childPath, JSON.stringify({
      type: 'session_meta',
      payload: {
        id: childId,
        source: { subagent: { thread_spawn: { parent_thread_id: parentId, depth: 1 } } },
      },
    }) + '\n')
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([{
      launcherId: 'h1',
      sessionId: parentId,
      engine: 'codex',
      transcriptPath: childPath,
      projectDir: '23',
      cwd: '/tmp/codex',
      tmuxPane: '%8',
      source: null,
      title: null,
      model: null,
      cliVersion: '0.144.6',
      processIdentity: null,
      registeredAt: 1,
      updatedAt: 1,
      lastHookAt: 1,
      lastTranscriptAt: 1,
    }]))

    const { registry } = await loadRegistryModule()
    registry.load()

    // Other fixtures can change a shared temporary-directory ancestor while the parent pool is
    // enumerated. That is a supported hold: keep the saved identity, then earn fresh evidence
    // through the same retry used by discovery, without reloading or weakening the route proof.
    if (registry.get(parentId)?.identityHold) {
      expect(registry.get(parentId)?.identityHold).toContain('directory or ancestor changed during enumeration')
      expect(registry.get(parentId)?.transcriptPath).toBe(childPath)
      expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))[0]).toMatchObject({ sessionId: parentId, transcriptPath: childPath })
      await vi.waitFor(async () => {
        ;(await registry.revalidateBinding('h1'))
        expect(registry.get(parentId)?.identityHold).toBeUndefined()
      }, { timeout: 1_000, interval: 20 })
    }
    expect(registry.get(parentId)?.identityHold).toBeUndefined()
    expect(registry.get(parentId)?.transcriptPath).toBe(parentPath)
    await registry.flush()
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))[0].transcriptPath).toBe(parentPath)
    expect((await registerProcess(registry, {
      launcherId: 'h1',
      engine: 'codex',
      sessionId: parentId,
      transcriptPath: childPath,
      tmuxPane: '%8',
    }))).toBeNull()
  })

  it('keeps the discovered process identity when a Cursor sessionStart omits it', async () => {
    const sessionId = '53d3843c-724e-47ff-ae3a-9fedfa328bba'
    const transcriptPath = join(
      dataDir,
      'projects',
      'workspace',
      'agent-transcripts',
      sessionId,
      `${sessionId}.jsonl`,
    )
    mkdirSync(join(transcriptPath, '..'), { recursive: true })
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, {
      launcherId: 'h1',
      engine: 'cursor',
      sessionId,
      transcriptPath,
      tmuxPane: '%3',
      processIdentity: { pid: 100, executable: 'agent', startMarker: 'old' },
      hookEvent: 'beforeSubmitPrompt',
    }))

    const resumed = (await registerProcess(registry, {
      launcherId: 'h1',
      engine: 'cursor',
      sessionId,
      transcriptPath,
      tmuxPane: '%3',
      hookEvent: 'sessionStart',
    }))

    expect(resumed?.entry.processIdentity).toEqual({ pid: 100, executable: 'agent', startMarker: 'old' })
  })

  it('persists a pending Cursor session and attaches its exact transcript later', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    expect((await registerProcess(registry, {
      launcherId: 'h1',
      engine: 'cursor',
      sessionId: '12345678-1234-1234-1234-123456789abc',
      tmuxPane: '%5',
      cwd: '/tmp/cursor',
      cliVersion: '2026.07.20-8cc9c0b',
    }))?.entry.transcriptPath).toBeNull()

    registry.load()
    expect(registry.get('12345678-1234-1234-1234-123456789abc')?.transcriptPath).toBeNull()

    const transcript = join(
      dataDir,
      'projects',
      'workspace',
      'agent-transcripts',
      '12345678-1234-1234-1234-123456789abc',
      '12345678-1234-1234-1234-123456789abc.jsonl',
    )
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, '{}\n')
    const attached = (await registerProcess(registry, {
      launcherId: 'h1',
      engine: 'cursor',
      sessionId: '12345678-1234-1234-1234-123456789abc',
      transcriptPath: transcript,
      tmuxPane: '%5',
    }))
    expect(attached?.entry.transcriptPath).toBe(transcript)
  })
})

describe('registry model coercion', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    dataDir = mkdtempSync(join(tmpdir(), 'adapter-registry-'))
  })

  afterEach(async () => {
    await settleRegistries()
    vi.useRealTimers()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })

  // Claude Code's hooks report `model` as {id, display_name}. Persisting that object took the daemon down
  // at STARTUP (runtimeProfile called .toLowerCase() on it) — and no restart could heal it, because the bad
  // value was already on disk.
  it('stores the id when the hook reports a model object', async () => {
    const transcriptPath = join(dataDir, 'm1.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, {
      launcherId: 'h1',
      sessionId: 'm1', transcriptPath, tmuxPane: '%1', cwd: '/tmp/demo',
      model: { id: 'claude-opus-4-8', display_name: 'Opus 4.8' } as unknown as string,
    }))
    expect(registry.get('m1')?.model).toBe('claude-opus-4-8')
  })

  it('keeps a plain string and drops anything else', async () => {
    const transcriptPath = join(dataDir, 'm2.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, { launcherId: 'h1', sessionId: 'm2', transcriptPath, tmuxPane: '%1', cwd: '/tmp/demo', model: 'gpt-5.6-sol' }))
    expect(registry.get('m2')?.model).toBe('gpt-5.6-sol')
    // A SECOND launcher, not the same one: one launcher owns one pane owns one agent, so registering
    // another session under 'h1' would be a rotation (which inherits the previous model) rather than the
    // fresh record this coercion check needs.
    ;(await registerProcess(registry, { launcherId: 'h2', sessionId: 'm3', transcriptPath, tmuxPane: '%2', cwd: '/tmp/demo', model: 42 as unknown as string }))
    expect(registry.get('m3')?.model).toBeNull()
  })
})

/**
 * A Command Code session announces itself BEFORE its transcript exists, so the path used to arrive only
 * with the first Stop hook — after the first turn had already failed for want of a watcher.
 */
describe('a Command Code session without a transcript path', () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'adapter-registry-cc-'))
  })

  afterEach(async () => {
    await settleRegistries()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.COMMANDCODE_HOME
  })

  it('gets the deterministic one derived from its cwd', async () => {
    process.env.COMMANDCODE_HOME = dataDir
    const { registry } = await loadRegistryModule()
    registry.load()
    const registered = (await registerProcess(registry, {
      launcherId: 'h1',
      engine: 'commandcode',
      sessionId: 'ae93cc89-0dff-452a-a875-33b1516bbc80',
      tmuxPane: '%9',
      cwd: '/workspace/project',
    }))
    // The file does not exist yet — that is the whole point. The watcher opens at offset 0 and chokidar
    // delivers the lines when the CLI finally writes them.
    expect(registered?.entry.transcriptPath).toBe(
      join(dataDir, 'projects', 'workspace-project', 'ae93cc89-0dff-452a-a875-33b1516bbc80.jsonl'),
    )
  })

  it('keeps a path the CLI reported over the derived one', async () => {
    process.env.COMMANDCODE_HOME = dataDir
    const { registry } = await loadRegistryModule()
    registry.load()
    const reported = join(dataDir, 'projects', 'somewhere-else', 'reported.jsonl')
    mkdirSync(join(dataDir, 'projects', 'somewhere-else'), { recursive: true })
    writeFileSync(reported, '')
    const registered = (await registerProcess(registry, {
      launcherId: 'h1',
      engine: 'commandcode',
      sessionId: 'reported',
      tmuxPane: '%9',
      cwd: '/workspace/project',
      transcriptPath: reported,
    }))
    expect(registered?.entry.transcriptPath).toBe(reported)
  })
})

/** Grok's SessionStart hook can run while its updates file is still empty or absent. Register the
 * deterministic ordinary layout immediately so the first remote prompt is not held waiting for a
 * UserPromptSubmit hook that only that same prompt can trigger. */
describe('a Grok session before updates.jsonl exists', () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'adapter-registry-grok-'))
    process.env.GROK_HOME = dataDir
  })

  afterEach(async () => {
    await settleRegistries()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
    delete process.env.GROK_HOME
  })

  it('derives the URL-encoded cwd path at SessionStart', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const registered = (await registerProcess(registry, {
      launcherId: 'h1',
      engine: 'grok',
      sessionId: '8184b11d-175e-46cb-9cee-cf41cafe70d2',
      tmuxPane: '%9',
      cwd: '/workspace/project with spaces',
      hookEvent: 'SessionStart',
    }))

    expect(registered?.entry.transcriptPath).toBe(join(
      dataDir,
      'sessions',
      encodeURIComponent('/workspace/project with spaces'),
      '8184b11d-175e-46cb-9cee-cf41cafe70d2',
      'updates.jsonl',
    ))
  })
})

describe('agent identity: the process owns the agent, the session is bound to it', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    dataDir = mkdtempSync(join(tmpdir(), 'adapter-registry-id-'))
  })
  afterEach(async () => {
    await settleRegistries()
    vi.useRealTimers()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })

  function transcript(name: string): string {
    const p = join(dataDir, `${name}.jsonl`)
    writeFileSync(p, '{}\n')
    return p
  }

  it('resolves a record by EITHER id', async () => {
    // Web and device address turn control with a bare sessionId (`cancel`, `question_response`) and
    // everything else with the agentId; both have to land on the same record.
    const { registry } = await loadRegistryModule()
    registry.load()
    const res = (await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    expect(res?.entry.agentId).toBe('agent-1')
    expect(registry.resolve('agent-1')?.sessionId).toBe('s1')
    expect(registry.resolve('s1')?.agentId).toBe('agent-1')
    expect(registry.byAgent('s1')).toBeUndefined()
    expect(registry.bySession('agent-1')).toBeUndefined()
  })

  it('a rotation rebinds the SAME agent instead of creating a second one', async () => {
    // `/clear` in claude (and `/new` in opencode) ends one session id and starts another in the same pane
    // under the same launcher. That is one agent with a new session underneath, not two agents.
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    const rot = (await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's2', transcriptPath: transcript('s2'), tmuxPane: '%1', cwd: '/tmp/demo' }))

    expect(rot?.rebound).toBe('s1')
    expect(rot?.isNew).toBe(true)          // the SESSION is new — the caller still announces it
    expect(registry.list()).toHaveLength(1)
    expect(registry.byAgent('agent-1')?.sessionId).toBe('s2')
    expect(registry.bySession('s1')).toBeUndefined()   // the dead session no longer resolves
    expect(registry.resolve('agent-1')?.boundAt).toBe(Date.now())
  })

  it('a re-register of the same session is not a rotation, and keeps the folder the row already has', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    // Claude's UserPromptSubmit carries the session's tracked SHELL directory, which follows every
    // Bash `cd`; the row's folder — what a resume or restore `cd`s into — must not follow it.
    const again = (await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo/cli' }))
    expect(again?.isNew).toBe(false)
    expect(again?.rebound).toBeNull()
    expect(registry.list()).toHaveLength(1)
    expect(registry.byAgent('agent-1')?.cwd).toBe('/tmp/demo')
    // A rotation is a new session and takes the folder it reports.
    const rot = (await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's2', transcriptPath: transcript('s2'), tmuxPane: '%1', cwd: '/tmp/demo/cli' }))
    expect(rot?.isNew).toBe(true)
    expect(registry.byAgent('agent-1')?.cwd).toBe('/tmp/demo/cli')
  })

  it('a first bind whose cwd is not the transcript\'s project folder takes the folder from the transcript', async () => {
    // A fork inherits its source's drifted cwd; `claude --resume` typed from a subfolder announces
    // that subfolder. Claude never moves the transcript out of the project dir it was started in,
    // so the file's own directory says which folder is the session's.
    const { registry } = await loadRegistryModule()
    registry.load()
    const project = join(dataDir, 'repo')
    const projectDir = join(dataDir, project.replace(/[^A-Za-z0-9]/g, '-'))
    mkdirSync(projectDir, { recursive: true })
    const path = join(projectDir, 's1.jsonl')
    writeFileSync(path, [
      JSON.stringify({ type: 'mode' }),
      JSON.stringify({ type: 'user', cwd: join(project, 'cli') }),
      JSON.stringify({ type: 'user', cwd: project }),
    ].join('\n') + '\n')
    const bound = (await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: path, tmuxPane: '%1', cwd: join(project, 'cli') }))
    expect(bound?.isNew).toBe(true)
    expect(registry.byAgent('agent-1')?.cwd).toBe(project)
    // The folder itself, spelled as given, is accepted as is.
    const rot = (await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's2', transcriptPath: (() => { const p2 = join(projectDir, 's2.jsonl'); writeFileSync(p2, JSON.stringify({ cwd: project }) + '\n'); return p2 })(), tmuxPane: '%1', cwd: project }))
    expect(rot?.isNew).toBe(true)
    expect(registry.byAgent('agent-1')?.cwd).toBe(project)
  })

  it('re-observing a pane follows the shell until a session is bound, then leaves the folder alone', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'agent-1', engine: 'terminal', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: processIdentity(101) }))
    ;(await registry.openProcessAgent({ engine: 'terminal', tmuxPane: '%1', cwd: '/tmp/demo/cli', processIdentity: processIdentity(101) }))
    expect(registry.byAgent('agent-1')?.cwd).toBe('/tmp/demo/cli')
    ;(await registerProcess(registry, { launcherId: 'agent-2', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%2', cwd: '/tmp/demo' }))
    ;(await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%2', cwd: '/tmp/demo/cli', processIdentity: processIdentity(102) }))
    expect(registry.byAgent('agent-2')?.cwd).toBe('/tmp/demo')
  })

  it('one engine session cannot belong to two agents', async () => {
    // `claude --resume <id>` in a second pane: the newest bind wins; both live process agents remain.
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    ;(await registerProcess(registry, { launcherId: 'agent-2', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%2', cwd: '/tmp/demo' }))
    expect(registry.list()).toHaveLength(2)
    expect(registry.resolve('s1')?.agentId).toBe('agent-2')
    expect(registry.byAgent('agent-1')?.sessionId).toBe('')
  })

  it('ignores a legacy launcherId and binds to the discovered pane process', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'process-agent', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: processIdentity(101) }))
    const res = (await registry.register({ launcherId: 'old-launcher', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    expect(res?.entry.agentId).toBe('process-agent')
    expect(registry.resolve('old-launcher')).toBeUndefined()
    const rot = (await registry.register({ launcherId: 'different-old-launcher', sessionId: 's2', transcriptPath: transcript('s2'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    expect(rot?.rebound).toBe('s1')
    expect(registry.list()).toHaveLength(1)
  })

  it('creates an agent at process discovery, before any engine session exists', async () => {
    const { registry, projectDisplayName } = await loadRegistryModule()
    registry.load()
    const opened = (await registry.openProcessAgent({ agentId: 'agent-1', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: processIdentity(101) }))
    expect(opened?.isNew).toBe(true)
    expect(opened?.entry.sessionId).toBe('')
    expect(registry.unbound().map((s) => s.agentId)).toEqual(['agent-1'])
    expect(registry.advertised().map((s) => s.agentId)).toEqual(['agent-1'])
    expect(registry.resolve('agent-1')?.agentId).toBe('agent-1')
    expect(projectDisplayName(opened!.entry)).toContain('demo')   // nameable while unbound

    // The engine reports its session later — same agent, now bound.
    const bound = (await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    expect(bound?.entry.agentId).toBe('agent-1')
    expect(registry.list()).toHaveLength(1)
    expect(registry.unbound()).toHaveLength(0)
    expect(registry.resolve('s1')?.agentId).toBe('agent-1')
  })

  it('restart contract: updateProcessIdentity swaps ONLY the process, keeping agentId/sessionId/runtimes', async () => {
    // This is the primitive a restart handler relies on: exit the engine process, relaunch it in the
    // same pane, and rebind the SAME agent to the new process — never look like delete+create.
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    const before = registry.resolve('agent-1')!
    // Registry entries are mutated in place (resolve() returns the live object), so the "before"
    // snapshot has to be copied — not just referenced — ahead of the swap.
    const beforeRuntimes = [...before.runtimes]
    const beforePrimary = before.primaryRuntimeKey
    const beforeIdentity = { ...before.processIdentity }

    const replacement = processIdentity(999)
    const ok = registry.updateProcessIdentity('agent-1', replacement)

    expect(ok).toBe(true)
    const after = registry.resolve('agent-1')!
    expect(after.agentId).toBe('agent-1')
    expect(after.sessionId).toBe('s1')
    expect(after.runtimes).toEqual(beforeRuntimes)
    expect(after.primaryRuntimeKey).toBe(beforePrimary)
    expect(after.processIdentity).toEqual(replacement)
    expect(after.processIdentity).not.toEqual(beforeIdentity)
    // Both lookups still resolve to the one record — swapping the process never splits the agent.
    expect(registry.resolve('s1')?.agentId).toBe('agent-1')
    expect(registry.list()).toHaveLength(1)
  })

  it('restart contract: updateProcessIdentity also resolves by bare sessionId', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))

    expect(registry.updateProcessIdentity('s1', processIdentity(999))).toBe(true)

    expect(registry.byAgent('agent-1')?.processIdentity).toEqual(processIdentity(999))
  })

  it('does not advertise persisted terminal locators before this daemon verifies them', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'agent-1', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: processIdentity(101) }))
    expect(registry.advertised()).toHaveLength(1)

    await registry.flush()
    registry.load()

    expect(registry.list()).toHaveLength(1)
    expect(registry.advertised()).toHaveLength(0)
    registry.setTerminalAvailable('agent-1', true)
    expect(registry.advertised().map((s) => s.agentId)).toEqual(['agent-1'])
  })

  it('keeps the agent id when an unbound launcher becomes a new process in the same pane', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({
      agentId: 'agent-1', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/new-folder',
      processIdentity: processIdentity(101),
    }))

    const replaced = (await registry.openProcessAgent({
      engine: 'claude', tmuxPane: '%1', cwd: '/tmp/new-folder', processIdentity: processIdentity(202),
    }))

    expect(replaced?.entry.agentId).toBe('agent-1')
    expect(replaced?.entry.sessionId).toBe('')
    expect(replaced?.entry.processIdentity).toEqual(processIdentity(202))
    expect(replaced?.isNew).toBe(false)
    expect(registry.list()).toHaveLength(1)
  })

  it('does not transfer a bound session to a replacement process in the same pane', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({
      agentId: 'bound-agent', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo',
      processIdentity: processIdentity(101),
    }))
    ;(await registerProcess(registry, {
      launcherId: 'bound-agent', sessionId: 's1', transcriptPath: transcript('s1'),
      tmuxPane: '%1', cwd: '/tmp/demo',
    }))

    const replacement = (await registry.openProcessAgent({
      agentId: 'replacement-agent', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo',
      processIdentity: processIdentity(202),
    }))

    expect(replacement?.entry.agentId).toBe('replacement-agent')
    expect(replacement?.entry.sessionId).toBe('')
    // BOTH ids, because the caller has to finish a removal the registry only
    // half did: the agent is already gone from here, so the agentId is the only
    // thing clients can be told to drop, and the sessionId the only thing the
    // daemon's own per-session state can be cleaned by.
    expect(replacement?.evicted).toMatchObject([{
      agentId: 'bound-agent',
      sessionId: 's1',
    }])
    expect(registry.resolve('s1')).toBeUndefined()
  })

  it('keeps a bound agent across a clock step that moved its ps start time but not its start ticks', async () => {
    // machine-remote-1, 2026-10-07: the Docker VM's clock was resynced after the Mac slept, every
    // `ps lstart` moved by hours, and each pane's unchanged engine got a new agent id.
    const { registry } = await loadRegistryModule()
    registry.load()
    const before = { ...processIdentity(101), startTicks: 26385008 }
    ;(await registry.openProcessAgent({ agentId: 'bound-agent', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: before }))
    ;(await registerProcess(registry, {
      launcherId: 'bound-agent', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo',
    }))

    const stepped = { ...before, startMarker: 'Tue Aug 11 01:00:41 2026' }
    const observed = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: stepped }))

    expect(observed).toMatchObject({ isNew: false, evicted: [] })
    expect(observed?.entry.agentId).toBe('bound-agent')
    expect(observed?.entry.sessionId).toBe('s1')
    expect(registry.byProcess('claude', stepped)?.agentId).toBe('bound-agent')

    // Same pid, other ticks: a different process that reused the pid, whatever its marker says.
    const reused = (await registry.openProcessAgent({
      agentId: 'replacement-agent', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo',
      processIdentity: { ...stepped, startTicks: 26385009 },
    }))
    expect(reused?.entry.agentId).toBe('replacement-agent')
    expect(reused?.evicted).toMatchObject([{ agentId: 'bound-agent', sessionId: 's1' }])
  })

  it('matches a row saved without start ticks by its marker once, then keeps the ticks', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'bound-agent', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: processIdentity(101) }))
    ;(await registerProcess(registry, {
      launcherId: 'bound-agent', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo',
    }))

    const upgraded = (await registry.openProcessAgent({
      engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: { ...processIdentity(101), startTicks: 7 },
    }))
    expect(upgraded).toMatchObject({ isNew: false, evicted: [] })
    expect(registry.byAgent('bound-agent')?.processIdentity?.startTicks).toBe(7)

    const stepped = (await registry.openProcessAgent({
      engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo',
      processIdentity: { ...processIdentity(101), startMarker: 'Tue Aug 11 01:00:41 2026', startTicks: 7 },
    }))
    expect(stepped?.entry.agentId).toBe('bound-agent')
    expect(stepped?.evicted).toEqual([])
  })

  it('removes an agent a resume left with no session and no process', async () => {
    // `claude --resume` in a second pane after quitting the first: the session
    // moves, and the agent it moved from has nothing left to be. Kept, it is a
    // second row for the same work that can never be opened — which is exactly
    // the "Terminal frozen" tile this removes.
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({
      agentId: 'old-agent', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo',
      processIdentity: processIdentity(401),
    }))
    ;(await registerProcess(registry, {
      launcherId: 'old-agent', sessionId: 's-resume', transcriptPath: transcript('s-resume'),
      tmuxPane: '%1', cwd: '/tmp/demo',
    }))
    registry.setActive('old-agent', false) // its engine was quit before the resume

    ;(await registry.openProcessAgent({
      agentId: 'new-agent', engine: 'claude', tmuxPane: '%2', cwd: '/tmp/demo',
      processIdentity: processIdentity(402),
    }))
    const bound = (await registerProcess(registry, {
      launcherId: 'new-agent', sessionId: 's-resume', transcriptPath: transcript('s-resume'),
      tmuxPane: '%2', cwd: '/tmp/demo',
    }))

    expect(bound?.orphaned).toEqual({ agentId: 'old-agent', sessionId: 's-resume' })
    expect(registry.byAgent('old-agent')).toBeUndefined()
    expect(registry.byAgent('new-agent')?.sessionId).toBe('s-resume')
  })

  it('leaves a still-running agent alone when its session is resumed elsewhere', async () => {
    // Its engine is alive, so it is a real second agent that merely became
    // unbound. Removing it would take a working tile off the screen.
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({
      agentId: 'live-agent', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo',
      processIdentity: processIdentity(501),
    }))
    ;(await registerProcess(registry, {
      launcherId: 'live-agent', sessionId: 's-live', transcriptPath: transcript('s-live'),
      tmuxPane: '%1', cwd: '/tmp/demo',
    }))

    ;(await registry.openProcessAgent({
      agentId: 'other-agent', engine: 'claude', tmuxPane: '%2', cwd: '/tmp/demo',
      processIdentity: processIdentity(502),
    }))
    const bound = (await registerProcess(registry, {
      launcherId: 'other-agent', sessionId: 's-live', transcriptPath: transcript('s-live'),
      tmuxPane: '%2', cwd: '/tmp/demo',
    }))

    expect(bound?.orphaned).toBeNull()
    expect(registry.byAgent('live-agent')).toBeDefined()
    expect(registry.byAgent('live-agent')?.sessionId).toBe('')
  })

  it('reports no eviction when the displaced agent still owns another pane', async () => {

    // It lost a terminal, not its life. Announcing it as deleted would take a
    // working tile off every client.
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({
      agentId: 'two-panes',
      engine: 'claude',
      runtimes: [
        { backend: 'tmux', paneId: '%1' },
        { backend: 'tmux', paneId: '%2' },
      ],

      cwd: '/tmp/demo',
      processIdentity: processIdentity(301),
    }))

    const replacement = (await registry.openProcessAgent({
      agentId: 'takes-pane-1', engine: 'codex', tmuxPane: '%1', cwd: '/tmp/demo',
      processIdentity: processIdentity(302),
    }))

    expect(replacement?.evicted).toEqual([])
    expect(registry.byAgent('two-panes')?.runtimes).toHaveLength(1)
  })


  it('re-observing the same runtime keeps the session it had already bound', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'agent-1', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: processIdentity(101) }))
    ;(await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    const again = (await registry.openProcessAgent({ agentId: 'agent-1', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: processIdentity(101) }))
    expect(again?.isNew).toBe(false)
    expect(again?.entry.sessionId).toBe('s1')
    expect(registry.list()).toHaveLength(1)
  })

  it('an unbound agent survives a daemon restart', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'agent-1', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: processIdentity(101) }))
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent('agent-1')?.sessionId).toBe('')
    expect(reloaded.unbound()).toHaveLength(1)
  })

  // A row that does not leave `starting` reads as "Starting" on the desk while its engine is working,
  // and the state is written from six places that cannot see each other. Each one says so, and a
  // settled row says nothing — so a log from a machine where it sticks names the pair doing it.
  it('names every launch change by the door it came through, and is silent when nothing changed', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((message: unknown) => {
      if (typeof message === 'string' && message.startsWith('[launch]')) lines.push(message)
    })
    try {
      const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%7' }], cwd: '/tmp/demo' }))!
      ;(await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%7', cwd: '/tmp/demo', processIdentity: processIdentity(707) }))
      registry.setLaunch(pending.agentId, { state: 'ready' })            // already ready — silent
      registry.setLaunch(pending.agentId, { state: 'failed', error: 'START_TIMEOUT' })
      const id = pending.agentId.slice(0, 8)
      expect(lines).toEqual([
        `[launch] ${id} starting → ready · openProcessAgent re-observed`,
        `[launch] ${id} ready → failed · setLaunch (START_TIMEOUT)`,
      ])

      // A bind ends the launch without naming it: the rebuilt row carries none.
      lines.length = 0
      registry.setLaunch(pending.agentId, { state: 'starting' })
      ;(await registerProcess(registry, { launcherId: pending.agentId, sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%7', cwd: '/tmp/demo' }))
      expect(lines.filter(line => line.includes('→ none'))).toHaveLength(1)
    } finally {
      log.mockRestore()
    }
  })

  it('opens a route-only pending agent and adopts the engine process without changing agentId', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({
      engine: 'claude',
      runtimes: [{ backend: 'tmux', paneId: '%7' }],
      cwd: '/tmp/demo',
    }))
    expect(pending).toMatchObject({ sessionId: '', processIdentity: null, launch: { state: 'starting' } })
    expect(registry.terminalAvailable(pending!.agentId)).toBe(true)

    const adopted = (await registry.openProcessAgent({
      engine: 'claude', tmuxPane: '%7', cwd: '/tmp/demo', processIdentity: processIdentity(707),
    }))
    expect(adopted?.entry.agentId).toBe(pending?.agentId)
    expect(adopted?.entry.launch).toEqual({ state: 'ready' })
    expect(registry.list()).toHaveLength(1)
  })

  describe('the name Harness gives an agent: who it is and when it started', () => {
    afterEach(async () => {
    await settleRegistries(); vi.useRealTimers() })
    const at = (y: number, mo: number, d: number, h: number, mi: number, sec = 0) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(y, mo - 1, d, h, mi, sec))
    }

    it('is the engine or DSH name and the local time, with no zero where it says nothing', async () => {
      const { registry } = await loadRegistryModule()
      registry.load()
      at(2026, 9, 17, 15, 26)
      const codex = (await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%3' }], cwd: '/Users/u/harnesses/codex-2026-09-17-15-26' }))!
      expect(registry.displayName(codex)).toBe('Codex harness 9-17 15:26')
      at(2026, 9, 3, 9, 5)
      const blender = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%4' }], cwd: '/tmp/b', dsh: 'autonomous/blender', label: ' Blender ' }))!
      expect(registry.displayName(blender)).toBe('Blender harness 9-3 9:05')
      const claude = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%5' }], cwd: '/tmp/c', label: '   ' }))!
      expect(registry.displayName(claude)).toBe('Claude harness 9-3 9:05')
    })

    it('takes the seconds when the same agent already has that minute, and counts nothing', async () => {
      const { registry } = await loadRegistryModule()
      registry.load()
      at(2026, 12, 25, 15, 26, 8)
      const first = (await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%6' }], cwd: '/tmp/a' }))!
      const second = (await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%7' }], cwd: '/tmp/a' }))!
      const other = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%8' }], cwd: '/tmp/a' }))!
      expect([first, second, other].map((agent) => registry.displayName(agent)))
        .toEqual(['Codex harness 12-25 15:26', 'Codex harness 12-25 15:26:08', 'Claude harness 12-25 15:26'])
      expect(registry.agentNamesInUse()).toEqual(expect.arrayContaining(['Codex harness 12-25 15:26', 'Codex harness 12-25 15:26:08']))
    })

    it('gives way to the session’s title, which moves with it, until a rename fixes a name — and survives reload', async () => {
      const { registry } = await loadRegistryModule()
      registry.load()
      at(2026, 9, 17, 15, 30)
      const first = (await registry.openPendingAgent({ engine: 'opencode', runtimes: [{ backend: 'tmux', paneId: '%7' }], cwd: '/tmp/demo' }))!
      const second = (await registry.openPendingAgent({ engine: 'opencode', runtimes: [{ backend: 'tmux', paneId: '%8' }], cwd: '/tmp/demo' }))!
      expect(registry.displayName(first)).toBe('OpenCode harness 9-17 15:30')
      const bound = (await registry.register({ engine: 'opencode', sessionId: 'session-named-by-time', tmuxPane: '%7', title: 'OC | Greeting' }))!.entry
      expect(registry.displayName(registry.byAgent(bound.agentId)!)).toBe('Greeting')
      expect(bound.defaultName).toBe('OpenCode harness 9-17 15:30')
      registry.updateTitle('session-named-by-time', 'OC | Plan the launch')
      expect(registry.displayName(registry.byAgent(bound.agentId)!)).toBe('Plan the launch')
      ;(await registry.rename(second.agentId, 'My project'))
      registry.updateTitle(second.agentId, 'OC | Something else')
      expect(registry.displayName(registry.byAgent(second.agentId)!)).toBe('My project')
      await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
      reloaded.load()
      expect(reloaded.displayName(reloaded.byAgent(first.agentId)!)).toBe('Plan the launch')
      expect(reloaded.displayName(reloaded.byAgent(second.agentId)!)).toBe('My project')
    })

    it('treats a harness-N from an earlier daemon as a name Harness gave, and a title replaces it', async () => {
      const { registry } = await loadRegistryModule()
      registry.load()
      const legacy = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%9' }], cwd: '/tmp/old', defaultName: 'harness-42' }))!
      expect(registry.displayName(legacy)).toBe('harness-42')
      registry.updateTitle(legacy.agentId, '✳ Unitree Go2 squats and wave')
      expect(registry.displayName(registry.byAgent(legacy.agentId)!)).toBe('Unitree Go2 squats and wave')
    })

    it('keeps a name the creator asked for through titles, binding and reload; blank means Harness names it', async () => {
      const { registry } = await loadRegistryModule()
      registry.load()
      at(2026, 9, 17, 16, 0)
      const named = (await registry.openPendingAgent({ engine: 'opencode', runtimes: [{ backend: 'tmux', paneId: '%10' }], cwd: '/tmp/demo', defaultName: ' Local model ' }))!
      expect(named.defaultName).toBe('Local model')
      expect(registry.displayName(named)).toBe('Local model')
      // The engine reporting a session title does not retitle a pane that was named at creation.
      const bound = (await registry.register({ engine: 'opencode', sessionId: 'session-named', tmuxPane: '%10', title: 'OC | Greeting' }))!.entry
      expect(registry.displayName(registry.byAgent(bound.agentId)!)).toBe('Local model')
      const unnamed = (await registry.openPendingAgent({ engine: 'opencode', runtimes: [{ backend: 'tmux', paneId: '%11' }], cwd: '/tmp/demo', defaultName: '  ' }))!
      expect(registry.displayName(unnamed)).toBe('OpenCode harness 9-17 16:00')
      await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
      reloaded.load()
      expect(reloaded.displayName(reloaded.byAgent(named.agentId)!)).toBe('Local model')
      expect(reloaded.displayName(reloaded.byAgent(unnamed.agentId)!)).toBe('OpenCode harness 9-17 16:00')
    })

    // By hand, 2026-11-11: the person pressed Start before they ever wrote to the agent, so the browser's ready line, typed for the
    // agent alone (a quiet delivery), was its conversation's first prompt. Claude Code titled the conversation "Harness browser
    // setup" and Codex "Run harness browser --help", and each agent was called that.
    it('never takes a title its engine gave in a quiet stretch, then or later: through a restart, a rebind and a stop', async () => {
      at(2026, 11, 11, 9, 41)
      let { registry, strictPersistedRow } = await loadRegistryModule()
      registry.load()
      const agent = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%12' }], cwd: '/tmp/demo' }))!
      const name = () => registry.displayName(registry.byAgent(agent.agentId)!)
      registry.updateTitle(agent.agentId, '✳ Harness browser setup', true)
      expect(name()).toBe('Claude harness 11-11 9:41')
      // Out of the stretch it is still the quiet line's title: Claude Code's activity mark moving makes no new one.
      registry.updateTitle(agent.agentId, '⠂ Harness browser setup')
      expect(name()).toBe('Claude harness 11-11 9:41')
      await registry.flush()
    ;({ registry, strictPersistedRow } = await loadRegistryModule())
      registry.load()
      registry.updateTitle(agent.agentId, '✳ Harness browser setup')
      expect(name()).toBe('Claude harness 11-11 9:41')
      const transcriptPath = join(dataDir, 'session-quiet.jsonl')
      writeFileSync(transcriptPath, '{}\n')
      ;(await registry.register({ sessionId: 'session-quiet', transcriptPath, tmuxPane: '%12', cwd: '/tmp/demo' }))
      registry.updateTitle('session-quiet', '✳ Harness browser setup')
      expect(name()).toBe('Claude harness 11-11 9:41')
      // A stopped agent's record (lib/stoppedAgents.ts) keeps it for its resume.
      const row = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')).find((r: { agentId: string }) => r.agentId === agent.agentId)
      expect(strictPersistedRow(row)?.quietTitle).toBe('Harness browser setup')
      // A title the engine gives the conversation anew, out of a stretch, names it as any does.
      registry.updateTitle('session-quiet', '✳ Fix the login test')
      expect(name()).toBe('Fix the login test')
    })

    it('keeps the name an agent had through a quiet stretch, and a name its person chose always', async () => {
      const { registry, isNameChosen } = await loadRegistryModule()
      registry.load()
      const agent = (await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%13' }], cwd: '/tmp/demo' }))!
      const name = () => registry.displayName(registry.byAgent(agent.agentId)!)
      registry.updateTitle(agent.agentId, 'Ready | Fix the login test | demo')
      expect(name()).toBe('Fix the login test')
      // Codex's terminal title holds its status and its folder beside the title: a new status is the same quiet title.
      registry.updateTitle(agent.agentId, 'Working | Run harness browser --help | demo', true)
      registry.updateTitle(agent.agentId, 'Ready | Run harness browser --help | demo')
      expect(name()).toBe('Fix the login test')
      ;(await registry.rename(agent.agentId, 'Login work'))
      registry.updateTitle(agent.agentId, 'Working | Open the dashboard | demo', true)
      expect(name()).toBe('Login work')
      expect(isNameChosen(registry.byAgent(agent.agentId)!)).toBe(true)
    })
  })

  it('keeps the named agent a pane was opened as through binding and reload, and drops one that is not an identifier', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const named = (await registry.openPendingAgent({ engine: 'opencode', runtimes: [{ backend: 'tmux', paneId: '%7' }], cwd: '/tmp/demo', agent: 'harness-compute', defaultName: 'Local model' }))!
    expect(named.agent).toBe('harness-compute')
    // A hook-triggered bind carries it forward, like `dsh` and `codexHome`.
    const bound = (await registry.register({ engine: 'opencode', sessionId: 'session-agent', tmuxPane: '%7', title: 'OC | Greeting' }))!.entry
    expect(bound.agent).toBe('harness-compute')
    // Absent is a general session; a shape the engine could not look a file up by is not kept.
    const plain = (await registry.openPendingAgent({ engine: 'opencode', runtimes: [{ backend: 'tmux', paneId: '%8' }], cwd: '/tmp/demo' }))!
    expect(plain.agent).toBeNull()
    const odd = (await registry.openPendingAgent({ engine: 'opencode', runtimes: [{ backend: 'tmux', paneId: '%9' }], cwd: '/tmp/demo', agent: '../etc' }))!
    expect(odd.agent).toBeNull()
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(named.agentId)!.agent).toBe('harness-compute')
    expect(reloaded.byAgent(plain.agentId)!.agent).toBeNull()
  })

  it('keeps the selected harness runtime through process binding and disk reload', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'opencode', runtimes: [{ backend: 'tmux', paneId: '%70' }],
      cwd: '/tmp/drawing', dsh: 'acme/drawing', dshRuntime: 'harness-opencode-original' }))!
    expect(pending.dshRuntime).toBe('harness-opencode-original')
    const bound = (await registry.register({ engine: 'opencode', sessionId: 'drawing-session', tmuxPane: '%70' }))!.entry
    expect(bound).toMatchObject({ engine: 'opencode', dsh: 'acme/drawing', dshRuntime: 'harness-opencode-original' })
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(pending.agentId)).toMatchObject({ engine: 'opencode', dsh: 'acme/drawing', dshRuntime: 'harness-opencode-original' })
  })

  it('persists a failed launch for reconnect while keeping its terminal route', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({
      engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%8' }], cwd: '/tmp/demo',
    }))!
    registry.setLaunch(pending.agentId, {
      state: 'failed', error: 'ENGINE_DID_NOT_START', detail: 'See terminal output.',
    })

    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(pending.agentId)).toMatchObject({
      active: false,
      launch: { state: 'failed', error: 'ENGINE_DID_NOT_START', detail: 'See terminal output.' },
      tmuxPane: '%8',
    })
  })

  it('persists a held launch: inactive, with the service it waits for and why, never a failure', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%11' }], cwd: '/tmp/demo' }))!
    registry.setLaunch(pending.agentId, { state: 'held', service: 'models', detail: `Waiting for the models service.${'.'.repeat(600)}` })
    expect(registry.byAgent(pending.agentId)).toMatchObject({ active: false, launch: { state: 'held', service: 'models' } })
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    const kept = reloaded.byAgent(pending.agentId)!
    expect(kept).toMatchObject({ active: false, launch: { state: 'held', service: 'models' }, tmuxPane: '%11' })
    expect(kept.launch?.state === 'held' && kept.launch.detail.length).toBe(500)
    // A held launch that does not say which service, or why, is no launch at all.
    for (const odd of [{ service: 'Models!', detail: 'x' }, { service: 7, detail: 'x' }, { service: 'models', detail: 7 }]) {
      reloaded.setLaunch(pending.agentId, { state: 'held', ...odd } as never)
      expect(reloaded.byAgent(pending.agentId)!.launch).toBeUndefined()
    }
  })

  // lib/engineHomes.ts: CLAUDE_CONFIG_DIR or CODEX_HOME in the person's profile put the engine's
  // transcripts where no root reached, and no agent bound there.
  it('takes a transcript beneath a home the person moved as the engine\'s own, and nothing beside it', async () => {
    const { validTranscriptPath } = await loadRegistryModule()
    const { adoptEngineHomes } = await import('./engineHomes.js')
    const moved = mkdtempSync(join(tmpdir(), 'adapter-moved-homes-'))
    try {
      const claudeFile = join(moved, 'claude-work', 'projects', '-work', 's1.jsonl')
      const codexFile = join(moved, 'codex-work', 'sessions', '2026', 'rollout-x.jsonl')
      const beside = join(moved, 'claude-work', 'elsewhere.jsonl')
      for (const file of [claudeFile, codexFile, beside]) { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, '{}\n') }
      expect(validTranscriptPath('claude', claudeFile)).toBe(false)
      expect(validTranscriptPath('codex', codexFile)).toBe(false)
      adoptEngineHomes({ CLAUDE_CONFIG_DIR: join(moved, 'claude-work'), CODEX_HOME: join(moved, 'codex-work') }, { claudeHome: dataDir, codexHome: dataDir })
      expect(validTranscriptPath('claude', claudeFile)).toBe(true)
      expect(validTranscriptPath('codex', codexFile)).toBe(true)
      // Beneath the moved home but outside its transcripts, and an agent's own profile still rules alone.
      expect(validTranscriptPath('claude', beside)).toBe(false)
      expect(validTranscriptPath('codex', codexFile, dataDir)).toBe(false)
    } finally {
      rmSync(moved, { recursive: true, force: true })
    }
  })

  it('validates a Codex transcript against the agent\'s own profile, not the daemon default', async () => {
    const { validTranscriptPath } = await loadRegistryModule()
    const profile = mkdtempSync(join(tmpdir(), 'adapter-codex-profile-'))
    try {
      const file = join(profile, 'sessions', 'rollout-x.jsonl')
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, '{}\n')
      expect(validTranscriptPath('codex', file, profile)).toBe(true)
      // Without the override this file sits outside the (default) trusted root and must be refused.
      expect(validTranscriptPath('codex', file)).toBe(false)
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  })

  it('registers a codex session against the profile it was created with', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const profile = mkdtempSync(join(tmpdir(), 'adapter-codex-profile-'))
    try {
      const pending = (await registry.openPendingAgent({
        engine: 'codex',
        runtimes: [{ backend: 'tmux', paneId: '%9' }],
        cwd: '/tmp/demo',
        codexHome: profile,
      }))!
      expect(pending.codexHome).toBe(profile)

      const transcriptFile = join(profile, 'sessions', 'rollout-x.jsonl')
      mkdirSync(join(transcriptFile, '..'), { recursive: true })
      writeFileSync(transcriptFile, JSON.stringify({ type: 'session_meta', payload: { id: 'sess-1', cwd: '/tmp/demo', source: 'cli' } }) + '\n')

      const result = (await registry.register({
        engine: 'codex',
        sessionId: 'sess-1',
        transcriptPath: transcriptFile,
        tmuxPane: '%9',
        cwd: '/tmp/demo',
        processIdentity: processIdentity(909),
      }))
      expect(result?.entry.sessionId).toBe('sess-1')
      expect(result?.entry.codexHome).toBe(profile)
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  })

  it('takes the gateway a hook reports for Claude Code, OpenCode and Hermes, keeps it through a hook that says nothing, and leaves Codex\'s to its argv', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const claude = { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }
    expect((await registerProcess(registry, { ...claude, gateway: 'ori' }))?.entry.gateway).toBe('ori')
    // An older hook, or one that did not say: the row keeps what the last one said.
    expect((await registerProcess(registry, claude))?.entry.gateway).toBe('ori')
    expect((await registerProcess(registry, { ...claude, gateway: null }))?.entry.gateway).toBeNull()
    for (const [engine, pane] of [['opencode', '%2'], ['hermes', '%3']] as const) {
      expect((await registerProcess(registry, { engine, sessionId: `${engine}-1`, tmuxPane: pane, cwd: '/tmp/demo', gateway: 'ori' }))?.entry.gateway).toBe('ori')
    }
    // Codex's argv says it, and its hook never speaks over that.
    ;(await registry.openProcessAgent({ engine: 'codex', tmuxPane: '%4', cwd: '/tmp/demo', processIdentity: processIdentity(104), gateway: 'ori' }))
    const rollout = join(dataDir, 'sessions', 'rollout-codex-1.jsonl')
    mkdirSync(join(rollout, '..'), { recursive: true })
    writeFileSync(rollout, JSON.stringify({ type: 'session_meta', payload: { id: 'codex-1', cwd: '/tmp/demo', source: 'cli' } }) + '\n')
    expect((await registry.register({ engine: 'codex', sessionId: 'codex-1', transcriptPath: rollout, tmuxPane: '%4', cwd: '/tmp/demo',
      processIdentity: processIdentity(104), gateway: null }))?.entry.gateway).toBe('ori')
  })

  it('fills a Codex row\'s home from its hook when the transcript is under it, and from nothing else', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const profile = mkdtempSync(join(tmpdir(), 'adapter-codex-profile-'))
    const other = mkdtempSync(join(tmpdir(), 'adapter-codex-other-'))
    const rollout = (home: string, id: string): string => {
      const file = join(home, 'sessions', `rollout-${id}.jsonl`)
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/tmp/demo', source: 'cli' } }) + '\n')
      return file
    }
    // A Codex discovery found in a pane, with no home of its own on the row.
    let pid = 900
    const discovered = async (id: string, transcriptPath: string, codexHome: string) => {
      const pane = `%${++pid}`
      ;(await registry.openProcessAgent({ engine: 'codex', tmuxPane: pane, cwd: '/tmp/demo', processIdentity: processIdentity(pid) }))
      return (await registry.register({ engine: 'codex', sessionId: id, transcriptPath, tmuxPane: pane, cwd: '/tmp/demo',
        processIdentity: processIdentity(pid), codexHome }))
    }
    try {
      const under = (await discovered('s-under', rollout(profile, 's-under'), profile))
      expect(under?.entry.codexHome).toBe(profile)
      expect(under?.refusedHome).toBeUndefined()
      // The transcript is under the daemon's own home: the session binds, and the home it named is not taken.
      const elsewhere = (await discovered('s-elsewhere', rollout(dataDir, 's-elsewhere'), profile))
      expect(elsewhere?.entry.sessionId).toBe('s-elsewhere')
      expect(elsewhere?.entry.codexHome).toBeNull()
      expect(elsewhere?.refusedHome).toBe(true)
      // The daemon's own home (CODEX_HOME, which exists), named another way: no home, and nothing refused.
      const link = join(other, 'default-link')
      symlinkSync(dataDir, link)
      for (const [n, named] of [`${dataDir}/`, link].entries()) {
        const own = (await discovered(`s-own-${n}`, rollout(dataDir, `s-own-${n}`), named))
        expect(own?.entry.codexHome).toBeNull()
        expect(own?.refusedHome).toBeUndefined()
      }
      // A home whose sessions folder is no folder cannot hold the registration up.
      const broken = join(other, 'broken')
      mkdirSync(broken)
      writeFileSync(join(broken, 'sessions'), '')
      const unreadable = (await discovered('s-broken', rollout(dataDir, 's-broken'), broken))
      expect(unreadable?.entry.sessionId).toBe('s-broken')
      expect(unreadable?.entry.codexHome).toBeNull()
      expect(unreadable?.refusedHome).toBe(true)
      // A row that has a home keeps it.
      ;(await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%99' }], cwd: '/tmp/demo', codexHome: profile }))
      const kept = (await registry.register({ engine: 'codex', sessionId: 's-kept', transcriptPath: rollout(profile, 's-kept'), tmuxPane: '%99',
        cwd: '/tmp/demo', processIdentity: processIdentity(999), codexHome: other }))
      expect(kept?.entry.codexHome).toBe(profile)
      expect(kept?.refusedHome).toBeUndefined()
      // Claude Code has no such home.
      const claude = (await registerProcess(registry, { launcherId: 'claude-1', sessionId: 'c1', transcriptPath: transcript('c1'), tmuxPane: '%1',
        cwd: '/tmp/demo', codexHome: profile }))
      expect(claude?.entry.codexHome).toBeNull()
      expect(claude).not.toHaveProperty('refusedHome')
    } finally {
      rmSync(profile, { recursive: true, force: true })
      rmSync(other, { recursive: true, force: true })
    }
  })

  it('never registers a delegated Codex session, agreeing with the hook server\'s admission', async () => {
    const { registry } = await loadRegistryModule()
    const { admitHook } = await import('../engines/hooks.js')
    registry.load()
    const profile = mkdtempSync(join(tmpdir(), 'adapter-codex-profile-'))
    try {
      ;(await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%10' }], cwd: '/tmp/demo', codexHome: profile }))
      const rollout = (id: string, source: unknown): string => {
        const file = join(profile, 'sessions', `rollout-${id}.jsonl`)
        mkdirSync(join(file, '..'), { recursive: true })
        writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/tmp/demo', source } }) + '\n')
        return file
      }
      const register = async (sessionId: string, transcriptPath: string) => (await registry.register({
        engine: 'codex', sessionId, transcriptPath, tmuxPane: '%10', cwd: '/tmp/demo', processIdentity: processIdentity(910),
      }))
      const child = rollout('child', { subagent: { thread_spawn: { parent_thread_id: 'parent', depth: 1 } } })
      expect(admitHook('codex', { transcriptPath: child })).toEqual({ accepted: false, reason: 'codex_subagent' })
      expect((await register('child', child))).toBeNull()
      const parent = rollout('parent', 'cli')
      expect(admitHook('codex', { transcriptPath: parent })).toEqual({ accepted: true })
      expect((await register('parent', parent))?.entry.sessionId).toBe('parent')
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  })

  it('keeps a name given before the agent had a session', async () => {
    // Names live under the ENGINE session id — that is what survives the launcher and comes back on a
    // resume, since the agent id is minted fresh each launch. An agent renamed while still unbound has
    // its name parked under the agent id, and the bind must carry it over.
    const { registry, projectDisplayName } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'agent-1', engine: 'claude', tmuxPane: '%1', cwd: '/tmp/demo', processIdentity: processIdentity(101) }))
    expect((await registry.rename('agent-1', 'Backend fix'))).toBeTruthy()
    expect(projectDisplayName(registry.byAgent('agent-1')!)).toBe('Backend fix')

    const bound = (await registerProcess(registry, { launcherId: 'agent-1', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    registry.inheritName('agent-1', 's1')
    expect(projectDisplayName(bound!.entry)).toBe('Backend fix')

    // …and a LATER agent that resumes the same session inherits it, because the key is the session.
    ;(await removeRegistryAgent(registry, 'agent-1'))
    const resumed = (await registerProcess(registry, { launcherId: 'agent-2', sessionId: 's1', transcriptPath: transcript('s1'), tmuxPane: '%1', cwd: '/tmp/demo' }))
    expect(projectDisplayName(resumed!.entry)).toBe('Backend fix')
  })

  it('loads a pre-agentId snapshot by reading launcherId as the agent id', async () => {
    // No migration file and no version gate: every record already carried the launcher uuid, and that
    // uuid IS the agent id.
    const path = transcript('legacy')
    const now = Date.now()
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([{
      sessionId: 'legacy-session', engine: 'claude', launcherId: 'legacy-agent', transcriptPath: path,
      projectDir: 'x', cwd: '/tmp/demo', tmuxPane: '%3', source: null, title: null, model: null,
      cliVersion: null, processIdentity: null, registeredAt: now, updatedAt: now,
      lastHookAt: now, lastTranscriptAt: now,
    }]))
    const { registry } = await loadRegistryModule()
    registry.load()
    expect(registry.byAgent('legacy-agent')?.sessionId).toBe('legacy-session')
    expect(registry.resolve('legacy-session')?.agentId).toBe('legacy-agent')
    // It is immediately rewritten without legacy ownership metadata.
    await registry.flush()
    const saved = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8')) as Array<Record<string, unknown>>
    expect(saved[0]).toMatchObject({ agentId: 'legacy-agent' })
    expect(saved[0]).not.toHaveProperty('launcherId')
  })
})

describe('registry across a reboot and pane loss', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    dataDir = mkdtempSync(join(tmpdir(), 'adapter-registry-reboot-'))
  })

  afterEach(async () => {
    await settleRegistries()
    vi.useRealTimers()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })

  /** A row as `agent_create` + a SessionStart hook leave it: bound, with a live-looking process. */
  function persistedRow(transcriptPath: string, overrides: Record<string, unknown> = {}) {
    return {
      schemaVersion: 2,
      active: true,
      launch: { state: 'ready' },
      agentId: 'agent-a',
      sessionId: 'session-a',
      boundAt: 1,
      engine: 'claude',
      gateway: null,
      grid: null,
      codexHome: null,
      bypassPermission: true,
      transcriptPath,
      projectDir: 'demo',
      cwd: '/tmp/demo',
      runtimes: [{ backend: 'tmux', paneId: '%3' }],
      primaryRuntimeKey: 'tmux\u0000%3',
      tmuxPane: '%3',
      source: null,
      title: null,
      model: null,
      cliVersion: null,
      processIdentity: processIdentity(4242),
      registeredAt: 1,
      updatedAt: 1,
      lastHookAt: 1,
      lastTranscriptAt: 1,
      ...overrides,
    }
  }

  it('keeps every agent after a reboot, clearing only what a reboot actually kills', async () => {
    const transcriptPath = join(dataDir, 'session-a.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    chmodSync(dataDir, 0o755)
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([persistedRow(transcriptPath, { codexHome: '/tmp/codex-work' })]))
    // A boot marker from the distant past: whichever way the platform identifies a boot, this is not it.
    writeLegacyStateFile(join(dataDir, 'registry-boot'), 'time:1')

    const { registry } = await loadRegistryModule()
    registry.load()

    expect(registry.rebootedSinceLastRun).toBe(true)
    expect(registry.byAgent('agent-a')).toMatchObject({
      agentId: 'agent-a',
      sessionId: 'session-a',
      engine: 'claude',
      cwd: '/tmp/demo',
      codexHome: '/tmp/codex-work',
      bypassPermission: true,
      runtimes: [{ backend: 'tmux', paneId: '%3' }],
      active: false,
      processIdentity: null,
    })
    // The cleared snapshot is on disk immediately: the boot marker was already refreshed, so a crash
    // before this save would otherwise leave the dead pid behind with no second reboot to notice it.
    await registry.flush()
    const saved = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8')) as Array<Record<string, unknown>>
    expect(saved[0]).toMatchObject({ agentId: 'agent-a', processIdentity: null, codexHome: '/tmp/codex-work', bypassPermission: true })

    // The next start on the SAME boot is not a reboot, and finds the row as the previous save left it.
    const again = await loadRegistryModule()
    again.registry.load()
    expect(again.registry.rebootedSinceLastRun).toBe(false)
    expect(again.registry.byAgent('agent-a')).toMatchObject({ processIdentity: null, bypassPermission: true })
  })

  it('leaves the process identity alone when the machine did not reboot', async () => {
    const transcriptPath = join(dataDir, 'session-a.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    chmodSync(dataDir, 0o755)
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([persistedRow(transcriptPath)]))

    const { registry } = await loadRegistryModule()
    registry.load()

    expect(registry.rebootedSinceLastRun).toBe(false)
    expect(registry.byAgent('agent-a')?.processIdentity).toEqual(processIdentity(4242))
    expect(registry.byProcess('claude', processIdentity(4242))?.agentId).toBe('agent-a')
  })

  it('does not take a step of the wall clock for a reboot', async () => {
    // A boot named by the moment it began moved with the clock: a daemon restarted after an NTP step,
    // a virtual machine resumed or a long sleep marked every agent dormant (round 29). macOS has a
    // per-boot id; Linux always used its own.
    const transcriptPath = join(dataDir, 'session-a.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    chmodSync(dataDir, 0o755)
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([persistedRow(transcriptPath)]))
    const first = await loadRegistryModule()
    first.registry.load()
    expect(first.registry.rebootedSinceLastRun).toBe(false)

    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 3 * 3_600_000)
      const again = await loadRegistryModule()
      again.registry.load()
      expect(again.registry.rebootedSinceLastRun).toBe(false)
      expect(again.registry.byAgent('agent-a')?.processIdentity).toEqual(processIdentity(4242))
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the permission mode from agent_create through a bind and a reload', async () => {
    const transcriptPath = join(dataDir, 'session-p.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()

    const pending = (await registry.openPendingAgent({
      engine: 'claude',
      runtimes: [{ backend: 'tmux', paneId: '%7' }],
      cwd: '/tmp/demo',
      permissionMode: 'plan',
    }))
    expect(pending?.permissionMode).toBe('plan')
    const bound = (await registry.register({ sessionId: 'session-p', transcriptPath, tmuxPane: '%7', cwd: '/tmp/demo' }))
    expect(bound?.entry.permissionMode).toBe('plan')

    const again = await loadRegistryModule()
    again.registry.load()
    expect(again.registry.byAgent(pending!.agentId)?.permissionMode).toBe('plan')

    const bogus = (await registry.openPendingAgent({
      engine: 'claude',
      runtimes: [{ backend: 'tmux', paneId: '%8' }],
      cwd: '/tmp/demo',
      permissionMode: '--dangerously-skip-permissions',
    }))
    expect(bogus).not.toHaveProperty('permissionMode')
  })

  it('carries bypassPermission from agent_create through the first hook bind', async () => {
    const transcriptPath = join(dataDir, 'session-b.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()

    const pending = (await registry.openPendingAgent({
      engine: 'claude',
      runtimes: [{ backend: 'tmux', paneId: '%9' }],
      cwd: '/tmp/demo',
      bypassPermission: true,
    }))
    expect(pending?.bypassPermission).toBe(true)

    const bound = (await registry.register({ sessionId: 'session-b', transcriptPath, tmuxPane: '%9', cwd: '/tmp/demo' }))
    expect(bound?.entry.agentId).toBe(pending!.agentId)
    expect(bound?.entry.bypassPermission).toBe(true)

    expect(registry.setBypassPermission(pending!.agentId, false)).toBe(true)
    expect(registry.byAgent(pending!.agentId)).not.toHaveProperty('bypassPermission')
    await registry.flush()
    const saved = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8')) as Array<Record<string, unknown>>
    expect(saved[0]).not.toHaveProperty('bypassPermission')
  })

  it('fills in the permission mode discovery read off a live argv, and keeps it across a reload', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({
      engine: 'claude',
      runtimes: [{ backend: 'tmux', paneId: '%9' }],
      cwd: '/tmp/demo',
      bypassPermission: true,
    }))
    expect(pending).not.toHaveProperty('permissionMode')

    expect(registry.setPermissionMode(pending!.agentId, 'full')).toBe(true)
    expect(registry.byAgent(pending!.agentId)?.permissionMode).toBe('full')
    // Idempotent; fill-only, so the recorded mode is never re-derived into another; and a name that
    // is not a mode is refused as it is on load.
    expect(registry.setPermissionMode(pending!.agentId, 'full')).toBe(true)
    expect(registry.setPermissionMode(pending!.agentId, 'plan')).toBe(false)
    expect(registry.setPermissionMode(pending!.agentId, '--dangerously-skip-permissions')).toBe(false)
    expect(registry.setPermissionMode('nope', 'full')).toBe(false)
    expect(registry.byAgent(pending!.agentId)?.permissionMode).toBe('full')

    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(pending!.agentId)?.permissionMode).toBe('full')
  })

  const GRID_LAUNCH = {
    networkId: 'grid-abc',
    networkName: 'Team grid',
    baseUrl: 'https://grid.example/grid-abc/relay/v1',
    apiKey: 'gridkey-abc123',
    model: 'gpt-5',
  }

  it('carries the grid — launch, key and observed assignment — through the first hook bind', async () => {
    // The first SessionStart hook rebuilds the row. Before this, it rebuilt it without `grid`, so the
    // agent was announced as "on no grid" until the next scan re-read the process; and without
    // `gridLaunch`, so nothing could ever put it back on its grid.
    const transcriptPath = join(dataDir, 'session-g.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()

    const pending = (await registry.openPendingAgent({
      engine: 'claude',
      runtimes: [{ backend: 'tmux', paneId: '%9' }],
      cwd: '/tmp/demo',
      grid: { baseUrl: GRID_LAUNCH.baseUrl, model: 'gpt-5' },
      gridLaunchRecord: { override: GRID_LAUNCH, webSearch: 'on' },
    }))!
    expect(pending.gridLaunch).toEqual(GRID_LAUNCH)
    expect(pending.gridWebSearch).toBe('on')
    expect(pending.launch).toEqual({ state: 'starting' })

    const bound = (await registry.register({ sessionId: 'session-g', transcriptPath, tmuxPane: '%9', cwd: '/tmp/demo' }))
    expect(bound?.entry.agentId).toBe(pending.agentId)
    expect(bound?.entry).toMatchObject({
      grid: { baseUrl: GRID_LAUNCH.baseUrl, model: 'gpt-5' },
      gridLaunch: GRID_LAUNCH,
      gridWebSearch: 'on',
      gateway: null,
    })
    // The hook is the engine reporting in: the launch is over and the frame reads ready.
    expect(bound?.entry.launch).toBeUndefined()

    // Moved back to the engine's own login: the launch is gone, and a bind keeps it gone.
    expect(registry.setGridLaunch(pending.agentId, null)).toBe(true)
    expect((await registry.register({ sessionId: 'session-g', transcriptPath, tmuxPane: '%9', cwd: '/tmp/demo' }))?.entry.gridLaunch).toBeNull()
    expect(registry.setGridLaunch('nobody', null)).toBe(false)
  })

  it('keeps the remembered subscription model across a reload', async () => {
    // ⚠️ REGRESSION. A row is rebuilt from an explicit field list on load, so a field added to the
    // type and the setter but NOT to that list is written to disk and silently dropped by the next
    // load. It reads as "the setter never ran", which is where a day went — so what is pinned here
    // is survival across a RELOAD, not merely that the setter returned true.
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({
      engine: 'claude',
      runtimes: [{ backend: 'tmux', paneId: '%21' }],
      cwd: '/tmp/demo',
    }))!
    expect(await registry.confirmLaunch(pending.agentId, { subscriptionModel: 'opus',
      processIdentity: { pid: 21, startMarker: 'fixture-21', executable: 'claude' } })).toMatchObject({ state: 'confirmed' })

    // The reload is the whole test: a field missing from the rehydration list survives the write and
    // dies here.
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(pending.agentId)?.subscriptionModel).toBe('opus')

    // ...and the SECOND way it was lost: a hook bind rebuilds the row from named fields, so a field
    // the rebuild does not name is still on disk while memory has already forgotten it.
    const transcriptPath = join(dataDir, 'session-sub.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const bound = (await reloaded.register({ sessionId: 'session-sub', transcriptPath, tmuxPane: '%21', cwd: '/tmp/demo' }))
    expect(bound?.entry.agentId).toBe(pending.agentId)
    expect(bound?.entry.subscriptionModel).toBe('opus')
  })

  it('keeps what the agent was last shown running over a reload and a hook bind, dropped when it is no such thing', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%32' }], cwd: '/tmp/demo' }))!
    const shown = { selectedModel: `runtime-v1:${pending.agentId}:claude:opus@auto`, modelId: 'claude-opus-5-6', modelEffort: 'high', chosen: { at: 5, over: 'low' }, ultra: false }
    registry.byAgent(pending.agentId)!.shownModel = shown
    registry.saveProfile()
    await registry.flush()
    const reload = async () => { const { registry: next } = await loadRegistryModule(); next.load(); return next }
    const reloaded = await reload()
    expect(reloaded.byAgent(pending.agentId)?.shownModel).toEqual(shown)
    const transcriptPath = join(dataDir, 'session-shown.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const bound = await reloaded.register({ sessionId: 'session-shown', transcriptPath, tmuxPane: '%32', cwd: '/tmp/demo' })
    expect(bound?.entry).toMatchObject({ agentId: pending.agentId, shownModel: shown })
    for (const bad of ['opus', { selectedModel: 'opus@high' }, { ...shown, selectedModel: shown.selectedModel.replace(pending.agentId, 'other') },
      { ...shown, selectedModel: shown.selectedModel.replace(':claude:', ':codex:') }, { ...shown, modelId: 7 }, { ...shown, modelEffort: 'turbo' }, { ...shown, chosen: { at: 'now', over: null } },
      { ...shown, chosen: { at: 5, over: 'turbo' } }, { ...shown, ultra: 'on' }, { ...shown, selectedModel: shown.selectedModel.replace('opus', 'op\nus') },
      { ...shown, selectedModel: shown.selectedModel.replace('opus', '\u001b[31mopus') }, { ...shown, selectedModel: shown.selectedModel.replace('opus', 'o'.repeat(40_000)) }]) {
      reloaded.byAgent(pending.agentId)!.shownModel = bad as never
      reloaded.saveProfile()
      await reloaded.flush()
      const read = (await reload()).byAgent(pending.agentId)
      expect(read).toBeDefined(); expect(read, JSON.stringify(bad)).not.toHaveProperty('shownModel')
    }
    // The shell its engine leaves shows no model (#6412).
    reloaded.byAgent(pending.agentId)!.shownModel = shown
    reloaded.saveProfile()
    await reloaded.flush()
    const exited = await reload()
    expect(exited.byAgent(pending.agentId)?.shownModel).toEqual(shown)
    expect(await exited.confirmEngineExit(pending.agentId, 'shell')).toMatchObject({ state: 'confirmed', entry: { engine: 'terminal' } })
    expect(exited.byAgent(pending.agentId)).not.toHaveProperty('shownModel')
  })

  // Task #3395 (anh Dee, 11-05): an agent launched on Opus at xhigh came back on its engine's own default once
  // its session was reopened, since the launch's flags were for the first launch alone.
  it('keeps the launch model across a reload and a hook bind, replaced by its setter and gone with its engine', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({
      engine: 'claude',
      runtimes: [{ backend: 'tmux', paneId: '%31' }],
      cwd: '/tmp/demo',
      launchModel: { model: 'opus', effort: 'xhigh' },
    }))!
    expect(pending.launchModel).toEqual({ model: 'opus', effort: 'xhigh' })
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(pending.agentId)?.launchModel).toEqual({ model: 'opus', effort: 'xhigh' })
    const transcriptPath = join(dataDir, 'session-launch.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const bound = (await reloaded.register({ sessionId: 'session-launch', transcriptPath, tmuxPane: '%31', cwd: '/tmp/demo' }))
    expect(bound?.entry.agentId).toBe(pending.agentId)
    expect(bound?.entry.launchModel).toEqual({ model: 'opus', effort: 'xhigh' })
    expect((await reloaded.setLaunchModel(pending.agentId, { model: 'sonnet', effort: 'high' }))).toMatchObject({ agentId: pending.agentId, launchModel: { model: 'sonnet', effort: 'high' } })
    expect((await reloaded.setLaunchModel('nobody', null))).toBeNull()
    await reloaded.flush()
    const { registry: again } = await loadRegistryModule()
    again.load()
    expect(again.byAgent(pending.agentId)?.launchModel).toEqual({ model: 'sonnet', effort: 'high' })
    // A hand-edited record is dropped, never launched with.
    const plain = (await again.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%32' }], cwd: '/tmp/demo' }))!
    expect(plain.launchModel).toBeUndefined()
  })

  it('keeps an agent\'s launch flags across a reload, a hook bind and a stopped row, and drops an empty or malformed list', async () => {
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%41' }], cwd: '/tmp/demo' }))!
    expect(await registry.confirmLaunch(pending.agentId, { launchArgs: ['--chrome'],
      processIdentity: { pid: 41, startMarker: 'fixture-41', executable: 'claude' } })).toMatchObject({ state: 'confirmed' })
    await registry.flush()
    const { registry: reloaded, strictPersistedRow: strict } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(pending.agentId)?.launchArgs).toEqual(['--chrome'])
    // A hook bind rebuilds the row from named fields; the flags must survive it.
    const transcriptPath = join(dataDir, 'session-args.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const bound = (await reloaded.register({ sessionId: 'session-args', transcriptPath, tmuxPane: '%41', cwd: '/tmp/demo' }))
    expect(bound?.entry.launchArgs).toEqual(['--chrome'])
    // A stopped row goes through the normaliser on its way back from disk.
    const row = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')).find((r: { agentId: string }) => r.agentId === pending.agentId)
    expect(strict(row)?.launchArgs).toEqual(['--chrome'])
    expect(strict({ ...row, launchArgs: [1, '--x'] })).not.toHaveProperty('launchArgs')
    expect(strict({ ...row, launchArgs: 'x' })).not.toHaveProperty('launchArgs')
    expect(strict({ ...row, launchArgs: [] })).not.toHaveProperty('launchArgs')
    // Empty clears the field rather than writing an empty array.
    expect(await reloaded.confirmLaunch(pending.agentId, { launchArgs: [],
      processIdentity: { pid: 41, startMarker: 'fixture-41', executable: 'claude' } })).toMatchObject({ state: 'confirmed' })
    expect('launchArgs' in reloaded.byAgent(pending.agentId)!).toBe(false)
    // A hand-edited record on disk loads without the field.
    const file = join(dataDir, 'registry.json')
    const rows = JSON.parse(readFileSync(file, 'utf8')) as Array<Record<string, unknown>>
    writeFileSync(file, JSON.stringify(rows.map(r => ({ ...r, launchArgs: [1, '--x'] }))), { mode: 0o600 })
    const { registry: hand } = await loadRegistryModule()
    hand.load()
    expect(hand.byAgent(pending.agentId)).not.toHaveProperty('launchArgs')
    writeFileSync(file, JSON.stringify(rows.map(r => ({ ...r, launchArgs: 'x' }))), { mode: 0o600 })
    const { registry: hand2 } = await loadRegistryModule()
    hand2.load()
    expect(hand2.byAgent(pending.agentId)).not.toHaveProperty('launchArgs')
    void registry; void strictPersistedRow
  })

  // The agent browser (services/agentBrowser.ts) starts only for an agent whose Browser is on.
  it('browser:true survives persist, parse and rebind; cleared on separate shell', async () => {
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%51' }], cwd: '/tmp/demo', browser: true }))!
    expect(pending.browser).toBe(true)
    const plain = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%52' }], cwd: '/tmp/demo' }))!
    expect(plain).not.toHaveProperty('browser')
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(pending.agentId)?.browser).toBe(true)
    expect(reloaded.byAgent(plain.agentId)).not.toHaveProperty('browser')
    const transcriptPath = join(dataDir, 'session-browser.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    expect((await reloaded.register({ sessionId: 'session-browser', transcriptPath, tmuxPane: '%51', cwd: '/tmp/demo' }))?.entry.browser).toBe(true)
    const row = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')).find((r: { agentId: string }) => r.agentId === pending.agentId)
    expect(strictPersistedRow(row)?.browser).toBe(true)
    expect(strictPersistedRow({ ...row, browser: 'yes' })).not.toHaveProperty('browser')
    // A hand-edited value on disk loads without the field.
    const file = join(dataDir, 'registry.json')
    const rows = JSON.parse(readFileSync(file, 'utf8')) as Array<Record<string, unknown>>
    writeFileSync(file, JSON.stringify(rows.map(r => ({ ...r, browser: 1 }))), { mode: 0o600 })
    const { registry: hand } = await loadRegistryModule()
    hand.load()
    expect(hand.byAgent(pending.agentId)).not.toHaveProperty('browser')
    // The shell left under a new identity is the person's: the agent's browser stays the agent's.
    const saved = { ...reloaded.byAgent(pending.agentId)!, active: false }
    // This fixture edited disk as a peer; refresh that durable owner before the strict transition.
    reloaded.load()
    const shell = (await releaseRegistryEngine(reloaded, pending.agentId, true))!
    expect(shell).not.toHaveProperty('browser')
    // Back from the archive on that pane, the agent is rebuilt from the row its archive kept, flag and all.
    expect((await reloaded.reinstateArchived(shell.agentId, saved, processIdentity(51)))?.browser).toBe(true)
  })

  // A fresh move's remembered conversation went with a retired model switch (#3901): a row an older release saved with
  // one loads without it, and its agent's moves reopen its own conversation (core/agents/retarget.ts).
  it('loads a row saved with a remembered subscription session without it', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const s1 = join(dataDir, 'S1.jsonl')
    writeFileSync(s1, '{}\n')
    ;(await registerProcess(registry, { launcherId: 'agent-1', sessionId: 'S1', transcriptPath: s1, tmuxPane: '%22', cwd: '/tmp/demo' }))
    const file = join(dataDir, 'registry.json')
    const rows = (JSON.parse(readFileSync(file, 'utf8')) as Array<Record<string, unknown>>).map(row => ({ ...row, subscriptionSessionId: 'S0' }))
    writeFileSync(file, JSON.stringify(rows), { mode: 0o600 })
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent('agent-1')).toMatchObject({ agentId: 'agent-1', sessionId: 'S1' })
    expect(reloaded.byAgent('agent-1')).not.toHaveProperty('subscriptionSessionId')
  })

  // The Swarm was deleted on 2026-11-14: a row a build before that saved may still name its Swarm role. It loads as any row, and
  // the role is dropped, from the registry's own rows and from a stopped harness's.
  it('drops the Swarm role a row from an older build saved, on load and from a stopped harness\'s row', async () => {
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', cwd: dataDir, runtimes: [{ backend: 'tmux', paneId: '%23' }] }))!
    const file = join(dataDir, 'registry.json')
    const row = (JSON.parse(readFileSync(file, 'utf8')) as Array<Record<string, unknown>>).find(r => r.agentId === pending.agentId)!
    const older = { ...row, swarmSkill: { role: 'agent', fallback: 'review', key: 'reviewer' } }
    expect(strictPersistedRow(older)).toEqual(strictPersistedRow(row))
    expect(strictPersistedRow(older)).not.toHaveProperty('swarmSkill')
    writeFileSync(file, JSON.stringify([older]), { mode: 0o600 })
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(pending.agentId)).toMatchObject({ agentId: pending.agentId, cwd: dataDir })
    expect(reloaded.byAgent(pending.agentId)).not.toHaveProperty('swarmSkill')
  })

  it('keeps strict conversation resume after the engine binds and the daemon reloads', async () => {
    const transcriptPath = join(dataDir, 'session-resumed.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const original = (await registerProcess(registry, {
      engine: 'claude', sessionId: 'session-resumed', transcriptPath, tmuxPane: '%21', cwd: '/tmp/demo',
    }))!.entry
    ;(await removeRegistryAgent(registry, original.agentId))
    ;(await registry.resumePendingAgent(original, [{ backend: 'tmux', paneId: '%22' }]))

    // SessionStart rebuilds the row. It must retain the policy that prevents a
    // later daemon restore from silently replacing this saved conversation.
    const bound = (await registry.register({
      engine: 'claude', sessionId: original.sessionId, transcriptPath, tmuxPane: '%22', cwd: '/tmp/demo', processIdentity: processIdentity(122),
    }))
    expect(bound?.entry.agentId).toBe(original.agentId)
    expect(bound?.entry.resumeOnly).toBe(true)
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(original.agentId)).toMatchObject({
      sessionId: original.sessionId, tmuxPane: '%22', resumeOnly: true,
    })
  })

  // A resumed row whose verified engine reports another conversation (a `/clear`, a `/new`, Codex's first prompt
  // naming a new thread) follows it, as any rotation does: the running engine is the truth, and a row failed over an
  // engine the person types into stayed failed for hours (docs/plans/2026-11-25-win-hook-admission-design.md, A).
  it('lets process discovery start a resumed row, and binds another conversation its process reports as a rotation', async () => {
    const transcriptPath = join(dataDir, 'resume-target.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    const original = (await registerProcess(registry, { engine: 'claude', sessionId: 'resume-target', transcriptPath, tmuxPane: '%21' }))!.entry
    ;(await removeRegistryAgent(registry, original.agentId))
    ;(await registry.resumePendingAgent(original, [{ backend: 'tmux', paneId: '%22' }]))
    ;(await registry.openProcessAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%22' }], processIdentity: processIdentity(122) }))
    // The engine is running in the row's pane, so the row has started — it no longer waits for a
    // hook a resume may never send. What it has NOT yet been told is which conversation reopened.
    expect(registry.byAgent(original.agentId)?.launch?.state).toBe('ready')
    expect(registry.byAgent(original.agentId)?.lastHookAt).toBe(0)
    const otherPath = join(dataDir, 'unexpected-new-session.jsonl')
    writeFileSync(otherPath, '{}\n')
    const rotated = (await registry.register({ engine: 'claude', sessionId: 'unexpected-new-session', transcriptPath: otherPath, tmuxPane: '%22', processIdentity: processIdentity(122) }))
    expect(rotated).toMatchObject({ isNew: true, rebound: 'resume-target', entry: { agentId: original.agentId,
      sessionId: 'unexpected-new-session', active: true, resumeOnly: true, launch: { state: 'ready' } } })
    expect(rotated!.entry.earlierSessionIds).toContain('resume-target')
    expect(existsSync(transcriptPath)).toBe(true) // the old conversation stays on disk
  })

  // A resume is confirmed by its own live engine process (`resumeStoppedAgent.ts`), which marks the row
  // ready BEFORE any hook arrives: the first hook after that may already name another conversation.
  it('binds another conversation on the first hook after the row was marked ready, as a rotation', async () => {
    const transcriptPath = join(dataDir, 'ready-first.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    const original = (await registerProcess(registry, { engine: 'claude', sessionId: 'ready-first', transcriptPath, tmuxPane: '%31' }))!.entry
    ;(await removeRegistryAgent(registry, original.agentId))
    ;(await registry.resumePendingAgent(original, [{ backend: 'tmux', paneId: '%32' }]))
    // What the resume service does the moment it sees the engine process in the pane.
    registry.setLaunch(original.agentId, { state: 'ready' })
    expect(registry.byAgent(original.agentId)?.lastHookAt).toBe(0)

    const otherPath = join(dataDir, 'somebody-elses-session.jsonl')
    writeFileSync(otherPath, '{}\n')
    const rotated = (await registry.register({ engine: 'claude', sessionId: 'somebody-elses-session', transcriptPath: otherPath, tmuxPane: '%32', processIdentity: processIdentity(132) }))
    expect(rotated).toMatchObject({ isNew: true, rebound: 'ready-first', entry: { agentId: original.agentId,
      sessionId: 'somebody-elses-session', active: true, resumeOnly: true, launch: { state: 'ready' } } })
    expect(rotated!.entry.earlierSessionIds).toContain('ready-first')
  })

  it('binds another conversation as a rotation after a reload', async () => {
    const transcriptPath = join(dataDir, 'before-reload.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    const original = (await registerProcess(registry, { engine: 'claude', sessionId: 'before-reload', transcriptPath, tmuxPane: '%21' }))!.entry
    ;(await removeRegistryAgent(registry, original.agentId))
    ;(await registry.resumePendingAgent(original, [{ backend: 'tmux', paneId: '%22' }]))
    expect((await registry.confirmLaunch(original.agentId, { processIdentity: processIdentity(122) })).state).toBe('confirmed')
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(original.agentId)).toMatchObject({ sessionId: 'before-reload', lastHookAt: 0, resumeOnly: true, launch: { state: 'ready' } })

    const otherPath = join(dataDir, 'after-reload.jsonl')
    writeFileSync(otherPath, '{}\n')
    const rotated = (await reloaded.register({ engine: 'claude', sessionId: 'after-reload', transcriptPath: otherPath, tmuxPane: '%22', processIdentity: processIdentity(122) }))
    expect(rotated).toMatchObject({ isNew: true, rebound: 'before-reload', entry: { agentId: original.agentId,
      sessionId: 'after-reload', active: true, resumeOnly: true, launch: { state: 'ready' } } })
    expect(rotated!.entry.earlierSessionIds).toContain('before-reload')
    // The rotation is saved: the next daemon reads the new conversation, not a failed row.
    await reloaded.flush()
    const { registry: again } = await loadRegistryModule()
    again.load()
    expect(again.byAgent(original.agentId)).toMatchObject({ sessionId: 'after-reload', active: true, launch: { state: 'ready' },
      earlierSessionIds: ['before-reload'] })
  })

  // A hook with no verified process cannot speak for the resumed engine: it may be another process in the pane.
  it('still binds no hook without a valid process identity on a never-hooked resumed row', async () => {
    const transcriptPath = join(dataDir, 'unverified-target.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    const original = (await registerProcess(registry, { engine: 'claude', sessionId: 'unverified-target', transcriptPath, tmuxPane: '%41' }))!.entry
    ;(await removeRegistryAgent(registry, original.agentId))
    ;(await registry.resumePendingAgent(original, [{ backend: 'tmux', paneId: '%42' }]))
    ;(await registry.openProcessAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%42' }], processIdentity: processIdentity(142) }))
    const before = registry.byAgent(original.agentId)!
    const otherPath = join(dataDir, 'unverified-other.jsonl')
    writeFileSync(otherPath, '{}\n')
    expect((await registry.register({ engine: 'claude', sessionId: 'unverified-other', transcriptPath: otherPath, tmuxPane: '%42' }))).toBeNull()
    expect(registry.byAgent(original.agentId)).toMatchObject({ sessionId: 'unverified-target', active: before.active, launch: before.launch })
  })

  // Review Focus 1: a build before this one saved such a row failed. Once discovery confirms its engine again, the next
  // hook of another conversation rotates it, and nobody has to act.
  it('recovers a row an older build failed with RESUME_SESSION_MISMATCH once its engine is confirmed', async () => {
    const transcriptPath = join(dataDir, 'session-a.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    chmodSync(dataDir, 0o755)
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([persistedRow(transcriptPath, {
      active: false, resumeOnly: true, lastHookAt: 0, launch: { state: 'failed', error: 'RESUME_SESSION_MISMATCH',
        detail: 'The agent reported a different conversation. The requested conversation is still saved.' } })]))
    const { registry } = await loadRegistryModule()
    registry.load()
    expect(registry.byAgent('agent-a')).toMatchObject({ active: false, launch: { state: 'failed', error: 'RESUME_SESSION_MISMATCH' } })
    // What discovery does for a launch that is not ready, over the engine still running in the pane.
    expect((await registry.confirmLaunch('agent-a', { processIdentity: processIdentity(4242) })).state).toBe('confirmed')

    const otherPath = join(dataDir, 'session-b.jsonl')
    writeFileSync(otherPath, '{}\n')
    const rotated = (await registry.register({ engine: 'claude', sessionId: 'session-b', transcriptPath: otherPath, tmuxPane: '%3', processIdentity: processIdentity(4242) }))
    expect(rotated).toMatchObject({ isNew: true, rebound: 'session-a', entry: { agentId: 'agent-a', sessionId: 'session-b',
      active: true, launch: { state: 'ready' } } })
    expect(registry.byAgent('agent-a')).toMatchObject({ sessionId: 'session-b', active: true, launch: { state: 'ready' } })
  })

  it('drops any launch state on the hook that proves the engine is up', async () => {
    const transcriptPath = join(dataDir, 'session-f.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%9' }], cwd: '/tmp/demo' }))!
    registry.setLaunch(pending.agentId, { state: 'failed', error: 'START_TIMEOUT' })
    const bound = (await registry.register({ sessionId: 'session-f', transcriptPath, tmuxPane: '%9', cwd: '/tmp/demo' }))
    expect(bound?.entry.launch).toBeUndefined()
  })

  it('persists the grid launch across a reboot and forgets one it cannot trust', async () => {
    const transcriptPath = join(dataDir, 'session-a.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    chmodSync(dataDir, 0o755)
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([
      persistedRow(transcriptPath, { grid: { baseUrl: GRID_LAUNCH.baseUrl, model: 'gpt-5' }, gridLaunch: GRID_LAUNCH }),
      persistedRow(transcriptPath, { agentId: 'agent-b', sessionId: 'session-b', runtimes: [{ backend: 'tmux', paneId: '%4' }], primaryRuntimeKey: 'tmux\u0000%4', tmuxPane: '%4', processIdentity: processIdentity(4243), grid: { baseUrl: GRID_LAUNCH.baseUrl, model: null }, gridLaunch: { baseUrl: GRID_LAUNCH.baseUrl } }),
      persistedRow(transcriptPath, { agentId: 'agent-c', sessionId: 'session-c', runtimes: [{ backend: 'tmux', paneId: '%5' }], primaryRuntimeKey: 'tmux\u0000%5', tmuxPane: '%5', processIdentity: processIdentity(4244) }),
    ]))
    writeLegacyStateFile(join(dataDir, 'registry-boot'), 'time:1')

    const { registry } = await loadRegistryModule()
    registry.load()
    expect(registry.rebootedSinceLastRun).toBe(true)
    // Kept verbatim: this is what restore relaunches the pane with.
    expect(registry.byAgent('agent-a')).toMatchObject({ processIdentity: null, gridLaunch: GRID_LAUNCH })
    // A half-remembered launch is worse than none — it would look like a grid launch and fail like one.
    expect(registry.byAgent('agent-b')?.gridLaunch).toBeNull()
    // A row from before the field existed stays distinguishable from "vendor login".
    expect(registry.byAgent('agent-c')).not.toHaveProperty('gridLaunch')
    const saved = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8')) as Array<Record<string, unknown>>
    expect(saved[0]).toMatchObject({ gridLaunch: GRID_LAUNCH })
    expect(saved[2]).not.toHaveProperty('gridLaunch')
  })

  it('a discovered Codex process fills in the profile it runs under, but never replaces one', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const opened = (await registry.openProcessAgent({ engine: 'codex', tmuxPane: '%5', processIdentity: processIdentity(77), codexHome: '/tmp/codex-work' }))!
    expect(opened.entry.codexHome).toBe('/tmp/codex-work')
    // Discovery cannot have seen the credential: a discovered grid agent is observed, never relaunched.
    expect(opened.entry.gridLaunch).toBeNull()

    expect(registry.setCodexHome(opened.entry.agentId, '/tmp/codex-other')).toBe(false)
    expect(registry.byAgent(opened.entry.agentId)?.codexHome).toBe('/tmp/codex-work')
    ;(await registry.openProcessAgent({ engine: 'codex', tmuxPane: '%5', processIdentity: processIdentity(77), codexHome: '/tmp/codex-other' }))
    expect(registry.byAgent(opened.entry.agentId)?.codexHome).toBe('/tmp/codex-work')

    const bare = (await registry.openProcessAgent({ engine: 'codex', tmuxPane: '%6', processIdentity: processIdentity(78) }))!
    expect(bare.entry.codexHome).toBeNull()
    expect(registry.setCodexHome(bare.entry.agentId, '/tmp/codex-work')).toBe(true)
    expect(registry.byAgent(bare.entry.agentId)?.codexHome).toBe('/tmp/codex-work')
    const claude = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%7', processIdentity: processIdentity(79) }))!
    expect(registry.setCodexHome(claude.entry.agentId, '/tmp/codex-work')).toBe(false)
  })

  it('clearProcessIdentity forgets the pid everywhere it is indexed', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const opened = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%5', processIdentity: processIdentity(77) }))
    const agentId = opened!.entry.agentId
    expect(registry.byProcess('claude', processIdentity(77))?.agentId).toBe(agentId)

    expect(registry.clearProcessIdentity(agentId)).toBe(true)
    expect(registry.byAgent(agentId)?.processIdentity).toBeNull()
    expect(registry.byProcess('claude', processIdentity(77))).toBeUndefined()
    expect(registry.clearProcessIdentity(agentId)).toBe(true) // idempotent
    expect(registry.clearProcessIdentity('nobody')).toBe(false)
  })

  it('admits a pending pane inside a complete discovery transaction before its callback continues', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const first = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%1', processIdentity: processIdentity(11) }))!.entry
    await registry.transaction(async () => {
      registry.setCwd(first.agentId, '/fixture/discovered')
      const pending = await registry.openPendingAgent({ agentId: 'pending-codex', engine: 'codex',
        runtimes: [{ backend: 'tmux', paneId: '%2' }], cwd: '/fixture/created' })
      expect(pending).toMatchObject({ agentId: 'pending-codex', engine: 'codex', tmuxPane: '%2', launch: { state: 'starting' } })
      const saved = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')) as RegisteredSession[]
      expect(saved.find(row => row.agentId === first.agentId)?.cwd).toBe('/fixture/discovered')
      expect(saved.find(row => row.agentId === 'pending-codex')).toMatchObject({ engine: 'codex', tmuxPane: '%2' })
      expect(registry.byAgent('pending-codex')).toEqual(pending)
      expect(registry.byAgent('pending-codex')).not.toBe(pending)
    })
  })

  /** A stopped agent, removed from the registry as a stop does, for a resume to admit again. */
  async function stoppedAgent(registry: Awaited<ReturnType<typeof loadRegistryModule>>['registry'], sessionId: string) {
    const transcriptPath = join(dataDir, `${sessionId}.jsonl`)
    writeFileSync(transcriptPath, '{}\n')
    const original = (await registerProcess(registry, { engine: 'claude', sessionId, transcriptPath, tmuxPane: '%21' }))!.entry
    ;(await removeRegistryAgent(registry, original.agentId))
    return original
  }
  /** The daemon's resume refusal lines, read until [stop] puts the console back. */
  function resumeRefusals() {
    const lines: string[] = []
    const error = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })
    return { lines: () => lines.filter(line => line.includes('resume admission failed')), stop: () => error.mockRestore() }
  }

  // A reconcile pass applies inside a transaction for as long as its handlers await (terminalAgentReconciler.ts). A resume
  // that wrote the registry meanwhile was refused, its new pane closed and the person answered RESUME_UNCONFIRMED: 4 of 20
  // Copilot resumes on a daemon (2026-12-03), whose log said only `[registry] resume admission failed · Error`.
  it('admits a resumed pane while a discovery transaction is still applying', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const original = await stoppedAgent(registry, 'resumed-in-pass')
    const refusals = resumeRefusals()
    // The pass's apply, awaiting one of its handlers until the resume's write has settled.
    let release!: () => void
    const pass = registry.transaction(() => new Promise<void>(resolve => { release = resolve }))
    let resumed: RegisteredSession | null
    try { resumed = await registry.resumePendingAgent(original, [{ backend: 'tmux', paneId: '%22' }]) }
    finally { release(); await pass; refusals.stop() }
    expect(refusals.lines()).toEqual([])
    expect(resumed).toMatchObject({ agentId: original.agentId, sessionId: 'resumed-in-pass', tmuxPane: '%22', launch: { state: 'starting' } })
    const saved = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')) as RegisteredSession[]
    expect(saved.find(row => row.agentId === original.agentId)).toMatchObject({ tmuxPane: '%22', launch: { state: 'starting' } })
  })

  // The resume's write commits the pass's batch so far early; the pass goes on, and its own commit saves what it changed
  // after, over the resumed row the resume wrote.
  it('a pass whose batch a resume committed early saves the rest of it and keeps the resumed row', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const original = await stoppedAgent(registry, 'resumed-mid-batch')
    const other = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%1', processIdentity: processIdentity(11) }))!.entry.agentId
    const saved = () => JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')) as RegisteredSession[]
    const cwd = (agentId: string) => saved().find(row => row.agentId === agentId)?.cwd
    let resumed: RegisteredSession | null = null
    await registry.transaction(async () => {
      registry.setCwd(other, '/fixture/before-resume')
      resumed = await registry.resumePendingAgent(original, [{ backend: 'tmux', paneId: '%22' }])
      expect(cwd(other)).toBe('/fixture/before-resume')
      registry.setCwd(other, '/fixture/after-resume')
      expect(cwd(other)).toBe('/fixture/before-resume')
    })
    expect(resumed).toMatchObject({ agentId: original.agentId, tmuxPane: '%22' })
    expect(cwd(other)).toBe('/fixture/after-resume')
    const row = { sessionId: 'resumed-mid-batch', tmuxPane: '%22', resumeOnly: true, launch: { state: 'starting' } }
    expect(saved().find(entry => entry.agentId === original.agentId)).toMatchObject(row)
    expect(registry.byAgent(original.agentId)).toMatchObject(row)
  })

  // Allowed inside a pass, a resume still never commits a half-done pane swap, and its line names the hold by its label,
  // never by an error's words (architecture.failureLogs.spec.ts).
  it('refuses a resume while the discovery batch holds an incomplete route swap, naming the refusal', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const original = await stoppedAgent(registry, 'resumed-mid-swap')
    const a = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%1', processIdentity: processIdentity(11) }))!.entry.agentId
    const b = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%2', processIdentity: processIdentity(12) }))!.entry.agentId
    const file = join(dataDir, 'registry.json'), before = readFileSync(file, 'utf8')
    const refusals = resumeRefusals()
    try {
      await registry.transaction(async () => {
        registry.updateRuntimes(a, [{ backend: 'tmux', paneId: '%2' }], 'tmux\u0000%2')
        try {
          expect(await registry.resumePendingAgent(original, [{ backend: 'tmux', paneId: '%22' }])).toBeNull()
          expect(readFileSync(file, 'utf8')).toBe(before)
        } finally { registry.updateRuntimes(b, [{ backend: 'tmux', paneId: '%1' }], 'tmux\u0000%1') }
      })
    } finally { refusals.stop() }
    expect(refusals.lines()).toEqual(['[registry] resume admission failed · IdentityReadUnavailable IDENTITY_UNAVAILABLE'
      + ' · registry batch incomplete'])
    expect(registry.byAgent(original.agentId)).toBeUndefined()
  })

  it('refuses a pending pane while the discovery batch contains an incomplete route swap', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const a = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%1', processIdentity: processIdentity(11) }))!.entry.agentId
    const b = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%2', processIdentity: processIdentity(12) }))!.entry.agentId
    const file = join(dataDir, 'registry.json'), before = readFileSync(file, 'utf8')
    await registry.transaction(async () => {
      registry.updateRuntimes(a, [{ backend: 'tmux', paneId: '%2' }], 'tmux\u0000%2')
      try {
        expect(await registry.openPendingAgent({ agentId: 'pending-codex', engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%3' }] })).toBeNull()
        expect(registry.byAgent('pending-codex')).toBeUndefined()
        expect(readFileSync(file, 'utf8')).toBe(before)
      } finally { registry.updateRuntimes(b, [{ backend: 'tmux', paneId: '%1' }], 'tmux\u0000%1') }
    })
    expect(JSON.parse(readFileSync(file, 'utf8')).map((row: RegisteredSession) => row.agentId).sort()).toEqual([a, b].sort())
  })

  it('refuses a pending pane whose route gained a durable peer owner during discovery', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%1', processIdentity: processIdentity(11) })
    const peer = new (registry.constructor as new () => typeof registry)()
    registryInstances.add(peer); peer.load()
    await registry.transaction(async () => {
      expect(await peer.openPendingAgent({ agentId: 'peer-codex', engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%2' }] })).not.toBeNull()
      const file = join(dataDir, 'registry.json'), peerBytes = readFileSync(file, 'utf8')
      expect(await registry.openPendingAgent({ agentId: 'pending-codex', engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%2' }] })).toBeNull()
      expect(registry.byAgent('pending-codex')).toBeUndefined()
      expect(readFileSync(file, 'utf8')).toBe(peerBytes)
      expect(peer.byAgent('peer-codex')).toMatchObject({ engine: 'codex', tmuxPane: '%2' })
    })
  })

  it('survives two restored panes swapping ids when done inside one transaction', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const a = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%1', processIdentity: processIdentity(11) }))!.entry.agentId
    const b = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%2', processIdentity: processIdentity(12) }))!.entry.agentId

    // A new tmux server hands out %1/%2 again, in the other order. Saved between the two updates, A
    // would claim %2 while B still lists it, and the save's route dedupe evicts one of them.
    await registry.transaction(() => {
      registry.updateRuntimes(a, [{ backend: 'tmux', paneId: '%2' }], 'tmux\u0000%2')
      registry.updateRuntimes(b, [{ backend: 'tmux', paneId: '%1' }], 'tmux\u0000%1')
    })

    expect(registry.byAgent(a)?.tmuxPane).toBe('%2')
    expect(registry.byAgent(b)?.tmuxPane).toBe('%1')
    const saved = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8')) as Array<Record<string, unknown>>
    expect(saved.map((row) => row.agentId).sort()).toEqual([a, b].sort())
  })

  it('flushes an acknowledged binding at exit without waiting for a discovery transaction', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const transcriptPath = join(dataDir, 'just-bound.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const pending = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%7', processIdentity: processIdentity(71) }))!.entry
    let finish!: () => void, admitted!: () => void
    const bound = new Promise<void>(resolve => { admitted = resolve })
    const batch = registry.transaction(async () => {
      await registry.register({ engine: 'claude', sessionId: 'just-bound', transcriptPath, tmuxPane: '%7' })
      admitted()
      await new Promise<void>(resolve => { finish = resolve })
    })
    await bound
    try {
      await registry.flush({ exiting: true })
      const saved = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))
      expect(saved.find((row: any) => row.agentId === pending.agentId).sessionId).toBe('just-bound')
    } finally { finish(); await batch }
  })

  it('never flushes an incomplete pane swap at exit or lets merge conflict resolution evict its other owner', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const a = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%1', processIdentity: processIdentity(11) }))!.entry.agentId
    const b = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%2', processIdentity: processIdentity(12) }))!.entry.agentId
    await registry.flush()
    const file = join(dataDir, 'registry.json'), before = readFileSync(file, 'utf8')
    let release!: () => void
    const batch = registry.transaction(() => {
      registry.updateRuntimes(a, [{ backend: 'tmux', paneId: '%2' }], 'tmux\u0000%2')
      return new Promise<void>(resolve => { release = resolve })
    })
    try {
      await expect(registry.flush({ exiting: true })).rejects.toThrow('registry storage write failed')
      expect(readFileSync(file, 'utf8')).toBe(before)
      expect(() => registry.updateRuntimes(b, [{ backend: 'tmux', paneId: '%1' }], 'tmux\u0000%1')).toThrow('registry is closing')
    } finally {
      release()
      await expect(batch).rejects.toThrow('registry is closing')
    }
    expect(JSON.parse(readFileSync(file, 'utf8')).map((row: any) => row.agentId).sort()).toEqual([a, b].sort())
  })

  it('stops holding saves back for a transaction that outlives its hold, and saves what it has changed', async () => {
    // A reconcile pass stuck inside its transaction held every save back for as long as it ran.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { registry } = await loadRegistryModule()
    registry.load()
    const saved = () => (JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8')) as Array<Record<string, unknown>>).map((row) => row.agentId)
    let finish!: () => void
    let inside!: string
    const stuck = registry.transaction(async () => {
      inside = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%7', processIdentity: processIdentity(71) }))!.entry.agentId
      await new Promise<void>((resolve) => { finish = resolve })
    }, { holdSavesMs: 50 })
    expect(existsSync(join(dataDir, 'registry.json')) ? saved() : []).not.toContain(inside)
    await vi.waitFor(() => expect(saved()).toContain(inside))
    expect(warn).toHaveBeenCalledWith('[registry] a transaction has held saves back for 50 ms; saving without waiting for it')
    // Saved as they happen from here on, and the stuck apply finishing changes nothing about that.
    const after = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%8', processIdentity: processIdentity(72) }))!.entry.agentId
    await registry.flush()
    expect(saved()).toContain(after)
    finish()
    await stuck
    // Strict ownership admission is published even inside a longer observation transaction.
    let during: string[] = []
    await registry.transaction(async () => {
      ;(await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%9', processIdentity: processIdentity(73) }))
      during = saved() as string[]
    }, { holdSavesMs: 60_000 })
    expect(during).toHaveLength(3)
    expect(saved()).toHaveLength(3)
    warn.mockRestore()
  })

  it('adopts a new process into an agent whose identity was cleared, keeping its id and session', async () => {
    const transcriptPath = join(dataDir, 'session-c.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const bound = (await registerProcess(registry, { sessionId: 'session-c', transcriptPath, tmuxPane: '%4', cwd: '/tmp/demo' }))
    const agentId = bound!.entry.agentId

    // What restore does: forget the dead pid, point the row at the recreated pane, launch pending.
    registry.clearProcessIdentity(agentId)
    registry.updateRuntimes(agentId, [{ backend: 'tmux', paneId: '%0' }], 'tmux\u0000%0')
    registry.setLaunch(agentId, { state: 'starting' })

    const adopted = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%0', processIdentity: processIdentity(500) }))
    expect(adopted).toMatchObject({ isNew: false, evicted: [] })
    expect(adopted?.entry.agentId).toBe(agentId)
    expect(adopted?.entry.sessionId).toBe('session-c')
    expect(registry.list()).toHaveLength(1)
  })
})

describe('a terminal: a pane that becomes an engine and back', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    dataDir = mkdtempSync(join(tmpdir(), 'adapter-registry-terminal-'))
  })

  afterEach(async () => {
    await settleRegistries()
    vi.useRealTimers()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })

  const pane = { backend: 'tmux' as const, paneId: '%9' }

  it('opens as engine `terminal`, marked terminalHost, and survives a reload that way', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const opened = (await registry.openPendingAgent({ engine: 'terminal', runtimes: [pane], cwd: '/tmp/work' }))!
    expect(opened).toMatchObject({ engine: 'terminal', terminalHost: true, sessionId: '', processIdentity: null })
    expect(opened.defaultName).toMatch(/^Terminal /)
    expect(registry.byRuntimeTerminal(pane)?.agentId).toBe(opened.agentId)

    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(opened.agentId)).toMatchObject({ engine: 'terminal', terminalHost: true })
  })

  it('adopts the engine started inside it — same agentId, process indexed under the engine — then a hook binds to it', async () => {
    const transcriptPath = join(dataDir, 'session-t.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const opened = (await registry.openPendingAgent({ engine: 'terminal', runtimes: [pane], cwd: '/tmp/work' }))!

    const adopted = (await registry.adoptEngine(opened.agentId, 'claude', processIdentity(909)))!
    expect(adopted.agentId).toBe(opened.agentId)
    expect(adopted).toMatchObject({ engine: 'claude', terminalHost: true, launch: { state: 'ready' }, active: true })
    expect(registry.byProcess('claude', processIdentity(909))?.agentId).toBe(opened.agentId)
    expect(registry.byRuntimeTerminal(pane)).toBeUndefined()
    expect(registry.byRuntimeEngine(pane, 'claude')?.agentId).toBe(opened.agentId)
    // An agent already running an engine is never re-labelled.
    expect((await registry.adoptEngine(opened.agentId, 'codex', processIdentity(910)))).toBeNull()

    const bound = (await registry.register({ engine: 'claude', sessionId: 'session-t', transcriptPath, tmuxPane: '%9', processIdentity: processIdentity(909) }))
    expect(bound?.entry.agentId).toBe(opened.agentId)
    expect(bound?.entry.terminalHost).toBe(true)
    expect(registry.list()).toHaveLength(1)
  })

  // The path a restore takes when it cannot see a pane's engine: the harness is archived (`retainExitedSession` saves
  // it), its pane goes to a new terminal row (`confirmEngineExit(…, 'successor')`), and its engine runs on. Seen again, it comes
  // back on that pane under its own id (DESKTOP-0TFH0OJ, 2026-11-10, CLI 0.5.97 and Hermes).
  it('gives a pane back to the archived harness whose own engine never left it, and only then', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const harness = (await registry.openPendingAgent({ engine: 'hermes', runtimes: [pane], cwd: '/tmp/work' }))!
    registry.updateProcessIdentity(harness.agentId, processIdentity(25492))
    const saved = { ...registry.byAgent(harness.agentId)!, active: false }
    const shell = (await releaseRegistryEngine(registry, harness.agentId, true))!
    expect(shell.agentId).not.toBe(harness.agentId)
    expect(registry.byAgent(harness.agentId)).toBeUndefined()

    // A conversation bound elsewhere, or an id live already, refuses and changes nothing.
    expect((await registry.reinstateArchived(shell.agentId, { ...saved, agentId: shell.agentId }, processIdentity(25492)))).toBeNull()
    expect((await registry.reinstateArchived('no-such-row', saved, processIdentity(25492)))).toBeNull()
    expect(registry.byAgent(shell.agentId)?.engine).toBe('terminal')

    const back = (await registry.reinstateArchived(shell.agentId, saved, processIdentity(25492)))!
    expect(back).toMatchObject({ agentId: harness.agentId, engine: 'hermes', defaultName: harness.defaultName, active: true,
      launch: { state: 'ready' }, processIdentity: processIdentity(25492) })
    expect(registry.byAgent(shell.agentId)).toBeUndefined()
    expect(registry.byRuntimeEngine(pane, 'hermes')?.agentId).toBe(harness.agentId)
    expect(registry.byProcess('hermes', processIdentity(25492))?.agentId).toBe(harness.agentId)
    expect(registry.list().map((row) => row.agentId)).toEqual([harness.agentId])
    // Not twice, and never over a row that is not a terminal.
    expect((await registry.reinstateArchived(shell.agentId, saved, processIdentity(25492)))).toBeNull()
    expect((await registry.reinstateArchived(harness.agentId, saved, processIdentity(25492)))).toBeNull()

    ;(await registry.flush())
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(harness.agentId)).toMatchObject({ engine: 'hermes', processIdentity: processIdentity(25492) })
  })

  it('takes the pane back from a terminal row that adopted the engine already, never from one with a conversation', async () => {
    const transcriptPath = join(dataDir, 'session-r.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const harness = (await registry.openPendingAgent({ engine: 'claude', runtimes: [pane], cwd: '/tmp/work' }))!
    registry.updateProcessIdentity(harness.agentId, processIdentity(915))
    const saved = { ...registry.byAgent(harness.agentId)!, active: false }
    const shell = (await releaseRegistryEngine(registry, harness.agentId, true))!
    const adopted = (await registry.adoptEngine(shell.agentId, 'claude', processIdentity(915)))!
    expect((await registry.reinstateArchived(adopted.agentId, { ...saved, engine: 'codex' }, processIdentity(915)))).toBeNull()

    ;(await registry.register({ engine: 'claude', sessionId: 'session-r', transcriptPath, tmuxPane: '%9', processIdentity: processIdentity(915) }))
    expect(registry.byAgent(adopted.agentId)?.sessionId).toBe('session-r')
    expect((await registry.reinstateArchived(adopted.agentId, saved, processIdentity(915)))).toBeNull()
    ;(await unbindRegistrySession(registry, 'session-r'))
    expect((await registry.reinstateArchived(adopted.agentId, saved, processIdentity(915)))?.agentId).toBe(harness.agentId)
    expect(registry.byAgent(adopted.agentId)).toBeUndefined()
  })

  it('tells the core each session\'s engine as it enters: opened, adopted, registered and loaded', async () => {
    // The core starts loading what that engine's sessions read then (engines/inProcess.ts `preloadEngine`).
    const transcriptPath = join(dataDir, 'session-e.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    const entered: string[] = []
    registry.onEnter = (engine) => entered.push(engine)
    registry.load()
    // Told as often as the row is indexed: what it starts is started once (engines/inProcess.ts).
    const opened = (await registry.openPendingAgent({ engine: 'terminal', runtimes: [pane], cwd: '/tmp/work' }))!
    expect(new Set(entered)).toEqual(new Set(['terminal']))
    ;(await registry.adoptEngine(opened.agentId, 'amp', processIdentity(913)))
    expect(entered.at(-1)).toBe('amp')
    entered.length = 0
    expect((await registerProcess(registry, { engine: 'claude', sessionId: 'session-e', transcriptPath, tmuxPane: '%10' }))).not.toBeNull()
    expect(entered).toContain('claude')
    ;(await registry.flush())

    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    const loaded: string[] = []
    reloaded.onEnter = (engine) => loaded.push(engine)
    reloaded.load()
    expect(new Set(loaded)).toEqual(new Set(['amp', 'claude']))
  })

  it('a SessionStart hook that beats the reconciler adopts the terminal at its pane rather than minting nothing', async () => {
    const transcriptPath = join(dataDir, 'session-h.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const opened = (await registry.openPendingAgent({ engine: 'terminal', runtimes: [pane], cwd: '/tmp/work' }))!
    const bound = (await registry.register({ engine: 'claude', sessionId: 'session-h', transcriptPath, tmuxPane: '%9', processIdentity: processIdentity(911) }))
    expect(bound?.entry.agentId).toBe(opened.agentId)
    expect(bound?.entry).toMatchObject({ engine: 'claude', terminalHost: true })
    expect(registry.list()).toHaveLength(1)
  })

  it('releases the engine when it exits: a live terminal again, with nothing of the engine left on it', async () => {
    const transcriptPath = join(dataDir, 'session-r.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const opened = (await registry.openPendingAgent({ engine: 'terminal', runtimes: [pane], cwd: '/tmp/work' }))!
    ;(await registry.adoptEngine(opened.agentId, 'claude', processIdentity(912)))
    ;(await registry.register({ engine: 'claude', sessionId: 'session-r', transcriptPath, tmuxPane: '%9', processIdentity: processIdentity(912) }))
    registry.setBypassPermission(opened.agentId, true)

    const released = (await releaseRegistryEngine(registry, opened.agentId))!
    expect(released.agentId).toBe(opened.agentId)
    expect(released).toMatchObject({ engine: 'terminal', terminalHost: true, active: true, launch: { state: 'ready' }, sessionId: '', processIdentity: null, transcriptPath: null, grid: null, model: null })
    // The pane's launch shape survives the engine: the same flags come back with the next launch.
    expect(released.bypassPermission).toBe(true)
    expect(registry.bySession('session-r')).toBeUndefined()
    expect(registry.byProcess('claude', processIdentity(912))).toBeUndefined()
    expect(registry.byRuntimeTerminal(pane)?.agentId).toBe(opened.agentId)
    expect(registry.terminalAvailable(opened.agentId)).toBe(true)
    // The strict transition also confirms an already-terminal owner. A plain agent whose engine exited? A terminal from now on.
    expect((await releaseRegistryEngine(registry, opened.agentId))).toMatchObject({ agentId: opened.agentId, engine: 'terminal' })
    const plain = (await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%10' }], cwd: '/tmp/x' }))!
    expect(plain.terminalHost).toBeUndefined()
    expect((await releaseRegistryEngine(registry, plain.agentId))).toMatchObject({ engine: 'terminal', terminalHost: true, active: true })
    expect(registry.byRuntimeTerminal({ backend: 'tmux', paneId: '%10' })?.agentId).toBe(plain.agentId)

    // And the next engine typed into the same shell is adopted just the same.
    expect((await registry.adoptEngine(opened.agentId, 'codex', processIdentity(913)))).toMatchObject({ engine: 'codex' })
  })
})

// The browser moves with its pane (decision 19): the core must know whose pane a shell was. Pane ids restart with every
// tmux server, so the shell's own row keeps the id of the agent that ended in it.
describe('a shell names the agent that ended in its pane', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    dataDir = mkdtempSync(join(tmpdir(), 'adapter-registry-previous-'))
  })

  afterEach(async () => {
    await settleRegistries()
    vi.useRealTimers()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })

  const tmux = (paneId: string) => ({ backend: 'tmux' as const, paneId })
  type Row = Record<string, unknown> & { agentId: string }
  const editRows = (edit: (row: Row) => Row): void => {
    const file = join(dataDir, 'registry.json')
    const rows = JSON.parse(readFileSync(file, 'utf8')) as Row[]
    writeFileSync(file, JSON.stringify(rows.map(edit)), { mode: 0o600 })
  }

  it('the shell an exit leaves names the agent that ended in its pane, through a save and a load; a release in place names nobody', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const harness = (await registry.openPendingAgent({ engine: 'claude', runtimes: [tmux('%61')], cwd: '/tmp/work', browser: true }))!
    const shell = (await releaseRegistryEngine(registry, harness.agentId, true))!
    expect(shell.agentId).not.toBe(harness.agentId)
    expect(shell.previousAgentId).toBe(harness.agentId)
    // The flag stays with the agent until a new agent takes the pane.
    expect(shell).not.toHaveProperty('browser')
    ;(await registry.flush())
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(shell.agentId)?.previousAgentId).toBe(harness.agentId)

    const plain = (await reloaded.openPendingAgent({ engine: 'codex', runtimes: [tmux('%62')], cwd: '/tmp/work', browser: true }))!
    const inPlace = (await releaseRegistryEngine(reloaded, plain.agentId))!
    expect(inPlace.agentId).toBe(plain.agentId)
    expect(inPlace).not.toHaveProperty('previousAgentId')
    expect(inPlace.browser).toBe(true)
  })

  it('the name goes when an engine is adopted in the shell', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const harness = (await registry.openPendingAgent({ engine: 'claude', runtimes: [tmux('%63')], cwd: '/tmp/work' }))!
    const shell = (await releaseRegistryEngine(registry, harness.agentId, true))!
    expect(shell.previousAgentId).toBe(harness.agentId)
    const adopted = (await registry.adoptEngine(shell.agentId, 'codex', processIdentity(963)))!
    expect(adopted).not.toHaveProperty('previousAgentId')
    ;(await registry.flush())
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(shell.agentId)).not.toHaveProperty('previousAgentId')
  })

  it('the name goes when the agent it names runs again: a resume, and a return from the archive', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const a = (await registry.openPendingAgent({ engine: 'claude', runtimes: [tmux('%64')], cwd: '/tmp/work' }))!
    const b = (await registry.openPendingAgent({ engine: 'hermes', runtimes: [tmux('%65')], cwd: '/tmp/work' }))!
    registry.updateProcessIdentity(b.agentId, processIdentity(965))
    const c = (await registry.openPendingAgent({ engine: 'codex', runtimes: [tmux('%66')], cwd: '/tmp/work' }))!
    const savedA = { ...registry.byAgent(a.agentId)!, active: false }
    const savedB = { ...registry.byAgent(b.agentId)!, active: false }
    const shellA = (await releaseRegistryEngine(registry, a.agentId, true))!
    const shellB = (await releaseRegistryEngine(registry, b.agentId, true))!
    const shellC = (await releaseRegistryEngine(registry, c.agentId, true))!
    const otherA = (await registry.openPendingAgent({ engine: 'terminal', runtimes: [tmux('%67')], cwd: '/tmp/work' }))!
    const otherB = (await registry.openPendingAgent({ engine: 'terminal', runtimes: [tmux('%68')], cwd: '/tmp/work' }))!
    ;(await registry.flush())
    // A second shell naming each agent (as a pane closed and reopened can leave), only through the file.
    editRows(row => row.agentId === otherA.agentId ? { ...row, previousAgentId: a.agentId }
      : row.agentId === otherB.agentId ? { ...row, previousAgentId: b.agentId } : row)
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(otherA.agentId)?.previousAgentId).toBe(a.agentId)
    expect(reloaded.byAgent(otherB.agentId)?.previousAgentId).toBe(b.agentId)

    // A resumed in another pane: both shells naming it forget it; the shells naming others keep their names.
    expect((await reloaded.resumePendingAgent(savedA, [tmux('%69')]))?.agentId).toBe(a.agentId)
    expect(reloaded.byAgent(shellA.agentId)).not.toHaveProperty('previousAgentId')
    expect(reloaded.byAgent(otherA.agentId)).not.toHaveProperty('previousAgentId')
    expect(reloaded.byAgent(shellB.agentId)?.previousAgentId).toBe(b.agentId)
    expect(reloaded.byAgent(shellC.agentId)?.previousAgentId).toBe(c.agentId)

    // B back from the archive on its own pane: the other shell naming it forgets it too.
    expect((await reloaded.reinstateArchived(shellB.agentId, savedB, processIdentity(965)))?.agentId).toBe(b.agentId)
    expect(reloaded.byAgent(otherB.agentId)).not.toHaveProperty('previousAgentId')
    expect(reloaded.byAgent(shellC.agentId)?.previousAgentId).toBe(c.agentId)

    ;(await reloaded.flush())
    const { registry: again } = await loadRegistryModule()
    again.load()
    expect(again.byAgent(shellA.agentId)).not.toHaveProperty('previousAgentId')
    expect(again.byAgent(otherA.agentId)).not.toHaveProperty('previousAgentId')
    expect(again.byAgent(otherB.agentId)).not.toHaveProperty('previousAgentId')
    expect(again.byAgent(shellC.agentId)?.previousAgentId).toBe(c.agentId)
  })

  it('a hand-edited name that is not an id, or on a row that is not a terminal, is dropped at load', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const harness = (await registry.openPendingAgent({ engine: 'claude', runtimes: [tmux('%70')], cwd: '/tmp/work' }))!
    const shell = (await releaseRegistryEngine(registry, harness.agentId, true))!
    const live = (await registry.openPendingAgent({ engine: 'codex', runtimes: [tmux('%71')], cwd: '/tmp/work' }))!
    ;(await registry.flush())
    editRows(row => row.agentId === shell.agentId ? { ...row, previousAgentId: '../../etc/passwd' }
      : row.agentId === live.agentId ? { ...row, previousAgentId: harness.agentId } : row)
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(shell.agentId)).not.toHaveProperty('previousAgentId')
    expect(reloaded.byAgent(live.agentId)).not.toHaveProperty('previousAgentId')
    // Not an object field at all on an older row: it loads as before.
    editRows(row => { const { previousAgentId: _gone, ...rest } = row; return rest as Row })
    const { registry: older } = await loadRegistryModule()
    older.load()
    expect(older.byAgent(shell.agentId)).toMatchObject({ engine: 'terminal' })
    expect(older.byAgent(shell.agentId)).not.toHaveProperty('previousAgentId')
  })

  // Whose Browser is on is the agent browser's own since 2026-11-15 (services/agentBrowser.ts): the eviction names the
  // agent, and the browser hears that its pane was taken (core/agentLife.ts `taken`).
  it('a process that takes a bound agent\'s pane names the agent it evicted, and nothing of its Browser', async () => {
    const transcriptPath = join(dataDir, 'evicted.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    ;(await registry.openProcessAgent({ agentId: 'off-agent', engine: 'claude', tmuxPane: '%73', cwd: '/tmp/demo', processIdentity: processIdentity(173) }))
    ;(await registerProcess(registry, { launcherId: 'off-agent', sessionId: 's-off', transcriptPath, tmuxPane: '%73', cwd: '/tmp/demo' }))
    const off = (await registry.openProcessAgent({ agentId: 'next-off', engine: 'claude', tmuxPane: '%73', cwd: '/tmp/demo', processIdentity: processIdentity(273) }))
    expect(off?.evicted).toMatchObject([{ agentId: 'off-agent', sessionId: 's-off' }])
    expect(off?.evicted[0]).not.toHaveProperty('browser')
  })
})

describe('lastOpenedAt: when an app last opened the agent, on the daemon clock', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    dataDir = mkdtempSync(join(tmpdir(), 'adapter-registry-opened-'))
  })

  afterEach(async () => {
    await settleRegistries()
    vi.useRealTimers()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })

  const OPENED = Date.UTC(2026, 8, 26, 9, 30)
  const onDisk = () => JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8')) as Array<Record<string, unknown>>

  it('stamps the daemon’s own clock, persists it, and leaves the bookkeeping `touchedAt` alone', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%41' }], cwd: '/tmp/demo' }))!
    expect(pending.lastOpenedAt).toBeUndefined()
    expect(onDisk()[0]).not.toHaveProperty('lastOpenedAt')
    const touchedAt = pending.touchedAt

    vi.setSystemTime(OPENED)
    const opened = registry.markOpened(pending.agentId)
    expect(opened?.lastOpenedAt).toBe(OPENED)
    expect(opened?.touchedAt).toBe(touchedAt)
    await registry.flush()
    expect(onDisk()[0]).toMatchObject({ agentId: pending.agentId, lastOpenedAt: OPENED, touchedAt })
    expect(registry.markOpened('nobody')).toBeNull()

    // The load rebuilds every row from a named list: a field missing there is written and then lost.
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(pending.agentId)?.lastOpenedAt).toBe(OPENED)
  })

  it('survives the hook that rebuilds the row — the first prompt after an open must not erase it', async () => {
    const transcriptPath = join(dataDir, 'session-opened.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%42' }], cwd: '/tmp/demo' }))!
    vi.setSystemTime(OPENED)
    registry.markOpened(pending.agentId)

    vi.setSystemTime(OPENED + 60_000)
    const bound = (await registry.register({ sessionId: 'session-opened', transcriptPath, tmuxPane: '%42', cwd: '/tmp/demo' }))
    expect(bound?.entry.agentId).toBe(pending.agentId)
    expect(bound?.entry.lastOpenedAt).toBe(OPENED)
    // ...and again on a re-register of the same session, then on disk.
    const again = (await registry.register({ sessionId: 'session-opened', transcriptPath, tmuxPane: '%42', cwd: '/tmp/demo' }))
    expect(again?.entry.lastOpenedAt).toBe(OPENED)
    expect(onDisk()[0]).toMatchObject({ agentId: pending.agentId, lastOpenedAt: OPENED })
  })

  it('never lets a hand-edited or nonsensical stamp reach the frame', async () => {
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%43' }], cwd: '/tmp/demo' }))!
    const row = onDisk()[0]
    expect(strictPersistedRow({ ...row, lastOpenedAt: OPENED })?.lastOpenedAt).toBe(OPENED)
    for (const bad of ['yesterday', -5, 0, 1.5, Number.NaN, null]) {
      expect(strictPersistedRow({ ...row, lastOpenedAt: bad })).not.toHaveProperty('lastOpenedAt')
    }

    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify([{ ...row, lastOpenedAt: 'yesterday' }]), { mode: 0o600 })
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(pending.agentId)).toBeTruthy()
    expect(reloaded.byAgent(pending.agentId)).not.toHaveProperty('lastOpenedAt')
  })
})

describe('who started it', () => {
  beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'adapter-startedby-')) })
  afterEach(async () => {
    await settleRegistries()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })

  it('keeps a harness another agent started as one, on the row, on disk and after a reload; the person\'s has none', async () => {
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    const byAgent = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%5' }], cwd: '/tmp/w', startedBy: 'agent' }))!
    const byPerson = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%6' }], cwd: '/tmp/w', startedBy: null }))!
    expect(byAgent.startedBy).toBe('agent')
    expect(byPerson).not.toHaveProperty('startedBy')
    expect(strictPersistedRow(JSON.parse(JSON.stringify(byAgent)))?.startedBy).toBe('agent')
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(byAgent.agentId)?.startedBy).toBe('agent')
    expect(reloaded.byAgent(byPerson.agentId)).not.toHaveProperty('startedBy')
  })

  it('survives the hook that rebuilds the row, so a restart keeps the pull request line', async () => {
    const transcriptPath = join(dataDir, 'session-started.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%8' }], cwd: '/tmp/demo', startedBy: 'agent' }))!
    const bound = (await registry.register({ sessionId: 'session-started', transcriptPath, tmuxPane: '%8', cwd: '/tmp/demo' }))
    expect(bound?.entry.agentId).toBe(pending.agentId)
    expect(bound?.entry.startedBy).toBe('agent')
    expect(registry.byAgent(pending.agentId)?.startedBy).toBe('agent')
  })

  it('keeps whose guest it was started for through the hook that rebuilds the row and a reload', async () => {
    const transcriptPath = join(dataDir, 'session-guest.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const pending = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%31' }], cwd: '/tmp/g', guest: 'kim@acme.io' }))!
    expect(pending.guest).toBe('kim@acme.io')
    expect((await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%32' }], cwd: '/tmp/o', guest: null }))).not.toHaveProperty('guest')
    ;(await registry.register({ sessionId: 'session-guest', transcriptPath, tmuxPane: '%31', cwd: '/tmp/g' }))
    expect(registry.byAgent(pending.agentId)?.guest).toBe('kim@acme.io')
    ;(await registry.flush())
    const reloaded = await loadRegistryModule()
    reloaded.registry.load()
    expect(reloaded.registry.byAgent(pending.agentId)?.guest).toBe('kim@acme.io')
  })

  it('keeps what it was forked from through the hooks that rebuild the row, on disk and after a reload', async () => {
    const forkedFrom = { agentId: 'p', name: 'Parent', sessionId: 'p-sess', transcriptPath: '/x/p-sess.jsonl' }
    const transcriptPath = join(dataDir, 'session-fork.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const fork = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%33' }], cwd: '/tmp/f', forkedFrom }))!
    const hook = { sessionId: 'session-fork', transcriptPath, tmuxPane: '%33', cwd: '/tmp/f' }
    expect((await registry.register(hook))?.entry.forkedFrom).toEqual(forkedFrom)
    // Each prompt's hook binds the same conversation again.
    await registry.register(hook)
    expect(registry.byAgent(fork.agentId)?.forkedFrom).toEqual(forkedFrom)
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(fork.agentId)).toMatchObject({ sessionId: 'session-fork', forkedFrom })
  })

  it('keeps which harness here started it, beside startedBy, through a reload and the hook that rebuilds the row', async () => {
    const transcriptPath = join(dataDir, 'session-child.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    const child = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%9' }], cwd: '/tmp/w', startedBy: 'agent', parentAgentId: 'lead-1' }))!
    expect(child.parentAgentId).toBe('lead-1')
    // Only beside startedBy: the person's harness has no starter, and neither has a malformed id.
    expect((await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%10' }], cwd: '/tmp/w', parentAgentId: 'lead-1' }))).not.toHaveProperty('parentAgentId')
    expect((await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%11' }], cwd: '/tmp/w', startedBy: 'agent', parentAgentId: '../x' }))).not.toHaveProperty('parentAgentId')
    const row = JSON.parse(JSON.stringify(child))
    expect(strictPersistedRow(row)?.parentAgentId).toBe('lead-1')
    expect(strictPersistedRow({ ...row, startedBy: undefined })).not.toHaveProperty('parentAgentId')
    expect(strictPersistedRow({ ...row, parentAgentId: 7 })).not.toHaveProperty('parentAgentId')
    const bound = (await registry.register({ sessionId: 'session-child', transcriptPath, tmuxPane: '%9', cwd: '/tmp/w' }))
    expect(bound?.entry.agentId).toBe(child.agentId)
    expect(bound?.entry.parentAgentId).toBe('lead-1')
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(child.agentId)?.parentAgentId).toBe('lead-1')
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify([{ ...row, parentAgentId: 'a b' }]), { mode: 0o600 })
    const { registry: edited } = await loadRegistryModule()
    edited.load()
    expect(edited.byAgent(child.agentId)).toBeTruthy()
    expect(edited.byAgent(child.agentId)).not.toHaveProperty('parentAgentId')
  })

  it('does not hand who started it to the shell its engine leaves behind under a new id', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const child = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%12' }], cwd: '/tmp/w', startedBy: 'agent', parentAgentId: 'lead-1' }))!
    // A new id with a starter is a new child to every window: it would open the person's shell beside the agent.
    const shell = (await releaseRegistryEngine(registry, child.agentId, true))!
    expect(shell.agentId).not.toBe(child.agentId)
    expect(shell).not.toHaveProperty('parentAgentId')
    // The same pane under its own id keeps it: that is still the harness the agent started.
    const kept = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%13' }], cwd: '/tmp/w', startedBy: 'agent', parentAgentId: 'lead-1' }))!
    expect((await releaseRegistryEngine(registry, kept.agentId))).toMatchObject({ agentId: kept.agentId, parentAgentId: 'lead-1' })
  })

  it('drops anything but another agent from a hand-edited row', async () => {
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    const entry = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%7' }], cwd: '/tmp/w' }))!
    const row = JSON.parse(JSON.stringify(entry))
    expect(strictPersistedRow({ ...row, startedBy: 'person' })).not.toHaveProperty('startedBy')
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify([{ ...row, startedBy: 'someone' }]), { mode: 0o600 })
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(entry.agentId)).toBeTruthy()
    expect(reloaded.byAgent(entry.agentId)).not.toHaveProperty('startedBy')
  })
})

describe('fork origin record', () => {
  beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'adapter-forkorigin-')) })
  afterEach(async () => {
    await settleRegistries()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })

  async function forkRow(forkedFrom: unknown) {
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    const entry = (await registry.openPendingAgent({
      engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%3' }], cwd: '/tmp/w',
      forkedFrom: forkedFrom as never,
    }))!
    const roundTrip = strictPersistedRow(JSON.parse(JSON.stringify(entry)))
    return { entry, roundTrip }
  }
  const origin = { agentId: 'p', name: 'Parent', sessionId: 'p-sess', transcriptPath: '/x/p-sess.jsonl' }

  it('R1 keeps the parent session and transcript exactly, on the entry and after a round trip', async () => {
    const { entry, roundTrip } = await forkRow(origin)
    expect(entry.forkedFrom).toEqual(origin)
    expect(roundTrip?.forkedFrom).toEqual(origin)
  })

  it('R2 drops a non-string session id', async () => {
    const { entry, roundTrip } = await forkRow({ agentId: 'p', name: 'P', sessionId: 42, transcriptPath: '/x/p.jsonl' })
    expect(entry.forkedFrom).toEqual({ agentId: 'p', name: 'P' })
    expect(roundTrip?.forkedFrom).toEqual({ agentId: 'p', name: 'P' })
  })

  it('R3 drops a relative transcript path but keeps the session', async () => {
    const { entry, roundTrip } = await forkRow({ ...origin, transcriptPath: 'relative.jsonl' })
    expect(entry.forkedFrom).toEqual({ agentId: 'p', name: 'Parent', sessionId: 'p-sess' })
    expect(roundTrip?.forkedFrom).toEqual({ agentId: 'p', name: 'Parent', sessionId: 'p-sess' })
  })

  it('R4 drops an oversized session id (and the path that depends on it)', async () => {
    const { entry, roundTrip } = await forkRow({ ...origin, sessionId: 's'.repeat(257) })
    expect(entry.forkedFrom).toEqual({ agentId: 'p', name: 'Parent' })
    expect(roundTrip?.forkedFrom).toEqual({ agentId: 'p', name: 'Parent' })
  })

  it('R5 drops a malformed origin altogether on a persisted row', async () => {
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    const entry = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%3' }], cwd: '/tmp/w' }))!
    const row = strictPersistedRow({ ...JSON.parse(JSON.stringify(entry)), forkedFrom: { agentId: 7 } })
    expect(row).toBeTruthy()
    expect('forkedFrom' in row!).toBe(false)
  })

  it('R6 round-trips a legacy origin with no extra keys', async () => {
    const { entry, roundTrip } = await forkRow({ agentId: 'p', name: 'P' })
    expect(entry.forkedFrom).toEqual({ agentId: 'p', name: 'P' })
    expect(Object.keys(entry.forkedFrom!).sort()).toEqual(['agentId', 'name'])
    expect(roundTrip?.forkedFrom).toEqual({ agentId: 'p', name: 'P' })
    expect(Object.keys(roundTrip!.forkedFrom!).sort()).toEqual(['agentId', 'name'])
  })

  it('R7 treats an empty session id as no session', async () => {
    const { entry, roundTrip } = await forkRow({ agentId: 'p', name: 'P', sessionId: '', transcriptPath: '/x/p.jsonl' })
    expect(entry.forkedFrom).toEqual({ agentId: 'p', name: 'P' })
    expect(roundTrip?.forkedFrom).toEqual({ agentId: 'p', name: 'P' })
  })

  it('does not keep unknown keys from a raw persisted origin', async () => {
    const { registry, strictPersistedRow } = await loadRegistryModule()
    registry.load()
    const entry = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%3' }], cwd: '/tmp/w' }))!
    const row = strictPersistedRow({ ...JSON.parse(JSON.stringify(entry)), forkedFrom: { ...origin, extra: 'x' } })
    expect(row?.forkedFrom).toEqual(origin)
  })
})

describe('fork origin record — persistence edges', () => {
  beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'adapter-forkorigin-v-')) })
  afterEach(async () => {
    await settleRegistries()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })
  const origin = { agentId: 'p', name: 'Parent', sessionId: 'p-sess', transcriptPath: '/x/p-sess.jsonl' }
  const onDisk = () => JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')) as Record<string, unknown>[]

  async function plainRow() {
    const mod = await loadRegistryModule()
    mod.registry.load()
    const entry = (await mod.registry.openPendingAgent({
      engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%5' }], cwd: '/tmp/w', codexHome: '/tmp/profile',
      dsh: 'autonomous/fixture', permissionMode: 'plan', bypassPermission: true, defaultName: 'My work',
    }))!
    return { ...mod, row: JSON.parse(JSON.stringify(entry)) as Record<string, unknown> }
  }

  it('changes nothing but forkedFrom on an old-format persisted row', async () => {
    const { strictPersistedRow, row } = await plainRow()
    const base = strictPersistedRow({ ...row, title: 'Kept', lastOpenedAt: 5 })!
    expect(base).toBeTruthy()
    const legacy = strictPersistedRow({ ...row, title: 'Kept', lastOpenedAt: 5, forkedFrom: { agentId: 'p', name: 'P' } })
    expect(legacy).toEqual({ ...base, forkedFrom: { agentId: 'p', name: 'P' } })
    // Rows written before forks existed, and rows that stored an explicit null, still load.
    expect(strictPersistedRow({ ...row, title: 'Kept', lastOpenedAt: 5, forkedFrom: null })).toEqual(base)
    expect(strictPersistedRow({ ...row, title: 'Kept', lastOpenedAt: 5, forkedFrom: 'garbage' })).toEqual(base)
  })

  it('keeps a transcript path only with a valid session id, and bounds every field', async () => {
    const { strictPersistedRow, row } = await plainRow()
    const forked = (forkedFrom: unknown) => strictPersistedRow({ ...row, forkedFrom })?.forkedFrom
    expect(forked({ agentId: 'p', name: 'P', transcriptPath: '/x/p.jsonl' })).toEqual({ agentId: 'p', name: 'P' })
    expect(forked({ ...origin, transcriptPath: `/${'a'.repeat(4096)}` })).toEqual({ agentId: 'p', name: 'Parent', sessionId: 'p-sess' })
    expect(forked({ ...origin, transcriptPath: `/${'a'.repeat(4095)}` })?.transcriptPath).toHaveLength(4096)
    expect(forked({ ...origin, sessionId: 's'.repeat(256) })?.sessionId).toHaveLength(256)
    expect(forked({ ...origin, transcriptPath: 42 })).toEqual({ agentId: 'p', name: 'Parent', sessionId: 'p-sess' })
    expect(forked({ agentId: 'p', name: 7 })).toEqual({ agentId: 'p', name: '' })
    expect(forked({ agentId: 'p', name: 'n'.repeat(200) })?.name).toHaveLength(120)
    expect(forked({ agentId: '', name: 'P' })).toBeUndefined()
    expect(forked(['p', 'P'])).toBeUndefined()
  })

  it('normalizes a fork origin handed to openPendingAgent the same way', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const entry = (await registry.openPendingAgent({
      engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%6' }], cwd: '/tmp/w',
      forkedFrom: { ...origin, extra: 'x' } as never,
    }))!
    expect(entry.forkedFrom).toEqual(origin)
    const blank = (await registry.openPendingAgent({
      engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%7' }], cwd: '/tmp/w', forkedFrom: { agentId: '', name: 'P' },
    }))!
    expect(blank).toBeTruthy()
    expect('forkedFrom' in blank).toBe(false)
  })

  it('writes the full fork origin to disk at fork time', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const entry = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%8' }], cwd: '/tmp/w', forkedFrom: origin }))!
    expect(onDisk().find(r => r.agentId === entry.agentId)?.forkedFrom).toEqual(origin)
  })

  it('loads a registry whose fork row has a malformed origin instead of refusing the file', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const entry = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%9' }], cwd: '/tmp/w', forkedFrom: origin }))!
    const [row] = onDisk()
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify([{ ...row, forkedFrom: { agentId: 7, sessionId: {} } }]), { mode: 0o600 })
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(entry.agentId)).toBeTruthy()
    expect(reloaded.byAgent(entry.agentId)?.forkedFrom ?? null).toBeNull()
    // Still writable.
    expect((await reloaded.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%10' }], cwd: '/tmp/w' }))).toBeTruthy()
  })

  // The real round trip for a LIVE fork: the daemon restarts while the fork is still unbound (the app
  // restarts it), and inheritance needs forkedFrom exactly then.
  it('keeps the fork origin of an unbound fork across a daemon restart', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const entry = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%11' }], cwd: '/tmp/w', forkedFrom: origin }))!
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(entry.agentId)?.forkedFrom).toEqual(origin)
  })

  it('keeps the full fork origin through a real load, a forced save and a re-read of the file', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const entry = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%12' }], cwd: '/tmp/w', forkedFrom: origin }))!
    // A fresh daemon loads the file, then something rewrites it (touch / launch change / bind elsewhere).
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(entry.agentId)?.forkedFrom).toEqual(origin)
    reloaded.setLaunch(entry.agentId, { state: 'failed', error: 'START_TIMEOUT' })
    expect(onDisk().find(r => r.agentId === entry.agentId)?.forkedFrom).toEqual(origin)
    const { registry: third } = await loadRegistryModule()
    third.load()
    expect(third.byAgent(entry.agentId)?.forkedFrom).toEqual(origin)
  })

  /** A fork bound to its own copy, and the hook that binds its pane to another conversation. */
  async function boundFork() {
    const { registry } = await loadRegistryModule()
    registry.load()
    const { agentId } = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%14' }], cwd: '/tmp/w', forkedFrom: origin }))!
    const bind = (sessionId: string, hook: Partial<RegisterInput> = {}) => {
      const transcriptPath = join(dataDir, `${sessionId}.jsonl`)
      writeFileSync(transcriptPath, '{}\n')
      return registry.register({ sessionId, transcriptPath, tmuxPane: '%14', cwd: '/tmp/w', ...hook })
    }
    return { registry, agentId, bind }
  }

  // Kept, a Change agent after a /clear would hand over the source's history, which the person had cleared, and an older
  // conversation resumed here would lose everything before the fork from its count.
  it('drops the fork origin once the fork moves to another conversation', async () => {
    const { registry, agentId, bind } = await boundFork()
    await bind('the-copy')
    await bind('after-clear')
    expect(registry.byAgent(agentId)).toMatchObject({ sessionId: 'after-clear' })
    expect(registry.byAgent(agentId)).not.toHaveProperty('forkedFrom')
    expect(onDisk().find(r => r.agentId === agentId)).not.toHaveProperty('forkedFrom')
  })

  // Nothing is replaced then, as the row has no conversation: only the hook's own word says it was cleared.
  it('drops the fork origin at a /clear that is the first hook to bind the fork', async () => {
    const { registry, agentId, bind } = await boundFork()
    await bind('after-clear', { source: 'clear' })
    expect(registry.byAgent(agentId)).toMatchObject({ sessionId: 'after-clear' })
    expect(registry.byAgent(agentId)).not.toHaveProperty('forkedFrom')
  })

  describe('a fork whose copy\'s transcript is gone is let go', () => {
    async function letGo() {
      const fork = await boundFork()
      await fork.bind('the-copy', { source: 'fork' })
      rmSync(join(dataDir, 'the-copy.jsonl'))
      await fork.registry.revalidateBinding(fork.agentId)
      expect(fork.registry.byAgent(fork.agentId)).toMatchObject({ sessionId: '', forkedFrom: origin })
      return fork
    }

    it('drops the fork origin at a /clear', async () => {
      const { registry, agentId, bind } = await letGo()
      await bind('after-clear', { source: 'clear' })
      expect(registry.byAgent(agentId)).toMatchObject({ sessionId: 'after-clear' })
      expect(registry.byAgent(agentId)).not.toHaveProperty('forkedFrom')
    })

    it('keeps it when the copy comes back', async () => {
      const { registry, agentId, bind } = await letGo()
      await bind('the-copy', { source: 'resume' })
      expect(registry.byAgent(agentId)).toMatchObject({ sessionId: 'the-copy', forkedFrom: origin })
    })
  })

  it('drops the fork origin when the first conversation it opens is the source\'s own', async () => {
    const { registry, agentId, bind } = await boundFork()
    await bind(origin.sessionId)
    expect(registry.byAgent(agentId)).toMatchObject({ sessionId: origin.sessionId })
    expect(registry.byAgent(agentId)).not.toHaveProperty('forkedFrom')
  })

  it('drops the fork origin with the conversation: let go for a fresh start, or taken by another agent', async () => {
    const { registry, agentId, bind } = await boundFork()
    await bind('the-copy')
    await unbindRegistrySession(registry, 'the-copy')
    expect(registry.byAgent(agentId)).toMatchObject({ sessionId: '', active: true })
    expect(registry.byAgent(agentId)).not.toHaveProperty('forkedFrom')

    const second = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%15' }], cwd: '/tmp/w', forkedFrom: origin }))!
    await bind('second-copy', { tmuxPane: '%15' })
    await bind('second-copy')
    expect(registry.byAgent(agentId)).toMatchObject({ sessionId: 'second-copy' })
    expect(registry.byAgent(second.agentId)).toMatchObject({ sessionId: '', active: true })
    expect(registry.byAgent(second.agentId)).not.toHaveProperty('forkedFrom')
  })

  // The next engine started in that shell is a conversation of its own.
  it.each([['in place', false], ['under a new id', true]] as const)('a shell a fork leaves %s is forked from nothing', async (_where, separateShell) => {
    const { registry, agentId } = await boundFork()
    const shell = (await releaseRegistryEngine(registry, agentId, separateShell))!
    expect(shell.engine).toBe('terminal')
    expect(shell.agentId === agentId).toBe(!separateShell)
    expect(shell).not.toHaveProperty('forkedFrom')
  })

  it('loads a legacy two-key fork origin without adding keys', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const entry = (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%13' }], cwd: '/tmp/w' }))!
    const [row] = onDisk()
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify([{ ...row, forkedFrom: { agentId: 'p', name: 'P' } }]), { mode: 0o600 })
    await registry.flush()
    const { registry: reloaded } = await loadRegistryModule()
    reloaded.load()
    expect(reloaded.byAgent(entry.agentId)?.forkedFrom).toEqual({ agentId: 'p', name: 'P' })
  })
})

// #6146: a restart or a retarget cleared the process and has not seen its engine come up yet.
describe('a row that waits for the engine a restart started', () => {
  beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'adapter-awaits-')) })
  afterEach(async () => {
    await settleRegistries()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })
  const file = () => join(dataDir, 'registry.json')
  const onDisk = () => (JSON.parse(readFileSync(file(), 'utf8')) as Array<Record<string, unknown>>)[0]
  const hook = () => ({ engine: 'claude' as const, sessionId: 'waits', transcriptPath: join(dataDir, 'waits.jsonl'), tmuxPane: '%40', cwd: '/tmp/w' })
  type Registry = Awaited<ReturnType<typeof loadRegistryModule>>['registry']
  const SERVER = '4242:1766000000'
  const waiting = async (): Promise<{ registry: Registry; agentId: string }> => {
    writeFileSync(join(dataDir, 'waits.jsonl'), '{}\n')
    const { registry } = await loadRegistryModule()
    registry.load()
    const { agentId } = (await registerProcess(registry, hook()))!.entry
    registry.clearProcessIdentity(agentId, SERVER)
    await registry.flush()
    expect(registry.byAgent(agentId)).toMatchObject({ processIdentity: null, awaitsEngine: SERVER })
    expect(onDisk()).toMatchObject({ processIdentity: null, awaitsEngine: SERVER })
    return { registry, agentId }
  }
  const TOKEN = '11111111-1111-1111-1111-111111111111'

  it.each<[string, (registry: Registry, agentId: string) => unknown]>([
    ['discovery attaches its engine', (registry, agentId) => registry.openProcessAgent({ agentId, engine: 'claude', tmuxPane: '%40', processIdentity: processIdentity(9) })],
    ['its process is observed', (registry, agentId) => registry.updateProcessIdentity(agentId, processIdentity(9))],
    ['a restart, a retarget or a restore commits', (registry, agentId) => registry.confirmLaunch(agentId, { processIdentity: processIdentity(9) })],
    ['a restore starts it', (registry, agentId) => registry.beginNativeDispatch(agentId, TOKEN)],
    ['a move to another home starts it', (registry, agentId) => registry.beginHomeRestart(agentId, TOKEN, { home: '/tmp/claude', transcriptPath: join(dataDir, 'waits.jsonl') })],
    ['its start fails', (registry, agentId) => registry.setLaunch(agentId, { state: 'failed', error: 'START_TIMEOUT' })],
    ['its start is held', (registry, agentId) => registry.setLaunch(agentId, { state: 'held', service: 'native', detail: 'Waiting.' })],
    ['its pane has gone', (registry, agentId) => registry.clearProcessIdentity(agentId)],
    ['its engine left it a shell', (registry, agentId) => registry.confirmEngineExit(agentId, 'shell')],
  ])('waits no more once %s, saved so too', async (_, ends) => {
    const { registry, agentId } = await waiting()
    await ends(registry, agentId)
    await registry.flush()
    expect(registry.byAgent(agentId)).toBeDefined()
    expect(registry.byAgent(agentId)).not.toHaveProperty('awaitsEngine')
    expect(onDisk()).not.toHaveProperty('awaitsEngine')
  })

  it('comes back from the archive, in the shell its engine left, waiting for nothing', async () => {
    const { registry, agentId } = await waiting()
    const saved = structuredClone(registry.byAgent(agentId)!)
    const shell = (await releaseRegistryEngine(registry, agentId, true))!
    expect(shell).not.toHaveProperty('awaitsEngine')
    expect(await registry.reinstateArchived(shell.agentId, saved, processIdentity(9))).not.toHaveProperty('awaitsEngine')
  })

  it('waits on over a hook that names no process, and over the next core\'s first step', async () => {
    const { registry, agentId } = await waiting()
    await registry.register(hook())
    expect(registry.byAgent(agentId)).toMatchObject({ processIdentity: null, awaitsEngine: SERVER })
    await registry.flush()
    const { registry: next } = await loadRegistryModule()
    next.load()
    next.setActive(agentId, false)
    await next.flush()
    expect(next.byAgent(agentId)).toMatchObject({ sessionId: 'waits', active: false, awaitsEngine: SERVER })
    expect(onDisk()).toMatchObject({ awaitsEngine: SERVER })
  })

  // `true`: a pty host's, which never gives a pane's number out again.
  it.each<[string | true]>([[true], ['7:1766000500']])('waits on the server its last restart was on: %s', async server => {
    const { registry, agentId } = await waiting()
    registry.clearProcessIdentity(agentId, server)
    await registry.flush()
    expect(onDisk()).toMatchObject({ awaitsEngine: server })
    const { registry: next } = await loadRegistryModule()
    next.load()
    expect(next.byAgent(agentId)).toMatchObject({ awaitsEngine: server })
  })

  it.each<[string, Record<string, unknown>]>([
    ['another value', { awaitsEngine: 'yes' }],
    ['a server\'s pid alone, which another may have by now', { awaitsEngine: '4242' }],
    ['a process beside it', { processIdentity: processIdentity(9) }],
    ['a launch that says otherwise', { launch: { state: 'failed', error: 'START_TIMEOUT' } }],
  ])('is read from disk only as it was written: %s', async (_, saved) => {
    const { registry, agentId } = await waiting()
    await registry.flush()
    writeFileSync(file(), JSON.stringify([{ ...onDisk(), ...saved }]), { mode: 0o600 })
    const { registry: next, strictPersistedRow } = await loadRegistryModule()
    next.load()
    expect(next.byAgent(agentId)).toBeDefined()
    expect(next.byAgent(agentId)).not.toHaveProperty('awaitsEngine')
    expect(strictPersistedRow({ ...registry.byAgent(agentId), ...saved })).not.toHaveProperty('awaitsEngine')
  })
})

describe('every field of a row at a bind', () => {
  beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'adapter-bindfields-')) })
  afterEach(async () => {
    await settleRegistries()
    rmSync(dataDir, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
    delete process.env.CLAUDE_PROJECTS_DIR
    delete process.env.CODEX_HOME
    delete process.env.CURSOR_HOME
  })

  /** What a bind does not keep, and why. Everything else a row has, it keeps: `register` rebuilds the row from named
   *  fields, and one it does not name is lost at the engine's first hook. */
  const NOT_KEPT: Partial<Record<keyof RegisteredSession, string>> = {
    launch: 'the hook is the engine reporting: whatever the launch was, it is over',
    creationId: 'the engine ran and has its first task: a later launch must never read it again',
    previousAgentId: 'of the shell an exit left, gone once an engine runs there',
    launcherId: 'of old records alone: the agent id is read from it at load',
    awaitsEngine: 'this row names a process, which ends the wait',
    touchedAt: 'when this bind changed the row',
    lastHookAt: 'when this bind\'s hook came',
  }

  /** A row with every field, each a value a bind would have to carry: `Required`, so a field added to the row fails the
   *  typecheck here until it has one, and then the test below until the bind names it or the list says why not. */
  const everyField = (row: RegisteredSession): Required<RegisteredSession> => ({
    // What the bind itself is made of: the row's own.
    schemaVersion: 2, agentId: row.agentId, sessionId: row.sessionId, engine: row.engine, active: row.active,
    transcriptPath: row.transcriptPath, projectDir: row.projectDir, cwd: row.cwd, runtimes: row.runtimes,
    primaryRuntimeKey: row.primaryRuntimeKey, tmuxPane: row.tmuxPane,
    processIdentity: processIdentity(4242), terminalHost: true, resumeOnly: true,
    boundAt: 5, registeredAt: 5, touchedAt: 5, lastHookAt: 5, lastTranscriptAt: 5, lastOpenedAt: 5,
    launch: { state: 'failed', error: 'START_TIMEOUT' }, awaitsEngine: true,
    identityHold: 'held', admissionHold: 'held', interpretationHold: 'held', evidenceRevision: 7,
    externalResume: {
      token: '0'.repeat(36), request: { sessionId: row.sessionId, engine: 'claude' }, takeOver: 'idle', phase: 'admitted',
      session: { sessionId: row.sessionId, engine: 'claude', cwd: '/tmp/w', origin: 'terminal', title: 'T', mtime: 1, transcriptPath: null },
    },
    closePlan: { id: '0'.repeat(36), requestedAt: 5, identity: 'identity', state: 'waiting' },
    gateway: 'ori', grid: { baseUrl: 'https://grid.example', model: null }, gridWebSearch: 'on', scmLaunch: { kind: 'git' },
    gridLaunch: { networkId: 'grid-1', networkName: 'Grid', baseUrl: 'https://grid.example/relay/v1', apiKey: 'fixture' },
    subscriptionModel: 'opus', launchModel: { model: 'opus', effort: 'high' }, launchArgs: ['--verbose'], browser: true,
    shownModel: { selectedModel: `runtime-v1:${row.agentId}:${row.engine}:opus@high` },
    previousAgentId: 'gone-agent', creationId: 'creation-0123456789', launcherId: 'legacy',
    codexHome: '/tmp/codex', claudeHome: '/tmp/claude', hermesHome: '/tmp/hermes', hermesHomeDerived: true,
    openclawStateDir: '/tmp/claw', openclawLocal: '/tmp/claw', earlierSessionIds: ['earlier'],
    firstTask: 'a task', firstTaskTyped: { text: 'a task', at: 5 },
    wordsInBox: { process: processIdentity(4242), at: 5 },
    dsh: 'autonomous/fixture', dshRuntime: 'runtime', agent: 'reviewer', bypassPermission: true, permissionMode: 'plan',
    forkedFrom: { agentId: 'p', name: 'Parent', sessionId: 'p-sess', transcriptPath: '/x/p-sess.jsonl' },
    startedBy: 'agent', parentAgentId: 'lead-1', guest: 'kim@acme.io',
    defaultName: 'My work', source: 'startup', title: 'Kept', quietTitle: 'Quiet', model: 'opus', cliVersion: '2.1.0',
  })
  /** These sit on a second row: OpenClaw's own, a task typed (never beside one still to type) and a resume (its launch is
   *  always over). */
  const ON_OPENCLAW: Array<keyof RegisteredSession> = ['openclawStateDir', 'openclawLocal', 'firstTaskTyped', 'resumeOnly']

  it('is kept, or is on the list with why', async () => {
    const { registry } = await loadRegistryModule()
    registry.load()
    const transcriptPath = join(dataDir, 'every-field.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const keys = Object.keys(everyField({} as RegisteredSession)) as Array<keyof RegisteredSession>
    const lost: string[] = []
    for (const [hook, fields] of [
      [{ engine: 'claude', sessionId: 'every-field', transcriptPath, tmuxPane: '%40', cwd: '/tmp/w' }, keys.filter(key => !ON_OPENCLAW.includes(key))],
      [{ engine: 'openclaw', sessionId: 'agent:main:every-field', tmuxPane: '%41', cwd: '/tmp/w' }, ON_OPENCLAW],
    ] as const) {
      const { agentId } = (await registry.openPendingAgent({ engine: hook.engine, runtimes: [{ backend: 'tmux', paneId: hook.tmuxPane }], cwd: '/tmp/w' }))!
      await registry.register(hook)
      const row = registry.byAgent(agentId)!
      const all = everyField(structuredClone(row))
      Object.assign(row, Object.fromEntries(fields.map(key => [key, all[key]])))
      await registry.register(hook)
      const bound = registry.byAgent(agentId)!
      lost.push(...fields.filter(key => !isDeepStrictEqual(bound[key], all[key])))
    }
    expect(lost.sort()).toEqual(Object.keys(NOT_KEPT).sort())
  })
})

// Filesystem durability deadlines are exercised separately from these deterministic fixture reads.
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
