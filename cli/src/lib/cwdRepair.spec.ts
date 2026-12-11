import { removeRegistryAgent } from '../testing/registryFixtures.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { RegisteredSession } from './registry.js'
import type { FolderAnswer, FolderFinding } from './folderCheck.js'
import { inChild } from '../testing/inChild.js'
import { notAFile } from '../testing/notAFile.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
// A loaded runner's disk (#5240): a registry image sync outlives every real wait, the write deadline too.
const disk = vi.hoisted(() => ({ held: undefined as undefined | { deadlines(): number, expire(): void } }))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original, { afterSync: async () => {
  if (disk.held?.deadlines()) disk.held.expire()
} }))
beforeEach(() => { disk.held = deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS) })

let directory = ''
let projects = ''
beforeEach(() => {
  vi.resetModules()
  directory = mkdtempSync(join(tmpdir(), 'harness-cwd-repair-'))
  projects = join(directory, 'projects')
  vi.stubEnv('ADAPTER_DATA_DIR', directory)
  vi.stubEnv('CLAUDE_PROJECTS_DIR', projects)
})
afterEach(() => {
  vi.doUnmock('node:fs')
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

const mangle = (p: string): string => p.replace(/[^A-Za-z0-9]/g, '-')
function transcript(project: string, sessionId: string, cwds: string[]): string {
  const dir = join(projects, mangle(project))
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${sessionId}.jsonl`)
  writeFileSync(path, [JSON.stringify({ type: 'mode' }), ...cwds.map((cwd) => JSON.stringify({ type: 'user', cwd }))].join('\n') + '\n')
  return path
}

async function fixture() {
  const { registry } = await import('./registry.js')
  const { StoppedAgentStore } = await import('./stoppedAgents.js')
  const { repairProjectCwds: repairClaudeCwd } = await import('./cwdRepair.js')
  const store = new StoppedAgentStore(join(directory, 'stopped-agents'))
  const project = join(directory, 'repo')
  mkdirSync(join(project, 'cli'), { recursive: true })
  const open = async (id: string, pane: string, cwd: string, extra: Pick<Partial<RegisteredSession>, 'forkedFrom'> = {}): Promise<RegisteredSession> =>
    (await registry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: pane }], cwd,
      defaultName: `Agent ${id}`, forkedFrom: extra.forkedFrom }))!
  const bind = async (row: RegisteredSession, sessionId: string, cwds: string[], under = project): Promise<RegisteredSession> => {
    const cwd = row.cwd!
    const path = transcript(under, sessionId, cwds)
    return (await registry.register({ sessionId, transcriptPath: path, cwd, engine: 'claude', runtimes: row.runtimes, processIdentity: { pid: 100 + Number(row.tmuxPane.slice(1)), executable: 'claude', startMarker: 'm' } }))!.entry
  }
  const logs: string[] = []
  return { registry, store, repairClaudeCwd, project, open, bind, logs, log: (m: string) => { logs.push(m) } }
}

describe('repairProjectCwds (Claude Code rows)', () => {
  it('moves drifted live and archived rows to their transcript folder, leaves the rest alone, and is idempotent', async () => {
    const { registry, store, repairClaudeCwd, project, open, bind, logs, log } = await fixture()
    // Drifted: the row says the subfolder, the transcript lives under the project and names it on line 3.
    const drifted = (await bind((await open('a', '%1', project)), 'sess-a', [join(project, 'cli'), project]))
    registry.setCwd(drifted.agentId, join(project, 'cli'))     // what the old hook path used to do
    // Right already: a subfolder launch whose transcript lives under that subfolder.
    ;(await bind((await open('b', '%2', join(project, 'cli'))), 'sess-b', [join(project, 'cli')], join(project, 'cli')))
    // Renamed since: no line names the folder the transcript sits in.
    const renamed = (await bind((await open('c', '%3', join(project, 'cli'))), 'sess-c', [join(directory, 'old-name')]))
    // Archived and drifted, with a name and activity time that must survive.
    const archivedRow = (await bind((await open('d', '%4', project)), 'sess-d', [join(project, 'cli'), project]))
    registry.setCwd(archivedRow.agentId, join(project, 'cli'))
    store.save({ ...registry.byAgent(archivedRow.agentId)!, defaultName: 'harness Desktop' })
    ;(await removeRegistryAgent(registry, archivedRow.agentId))
    const archivedBefore = store.get(archivedRow.agentId)!
    // A transcript-less fork of the drifted row, live and archived.
    const forkLive = (await open('e', '%5', join(project, 'cli'), { forkedFrom: { agentId: drifted.agentId, name: 'a' } }))
    const forkSaved = (await open('f', '%6', join(project, 'cli'), { forkedFrom: { agentId: archivedRow.agentId, name: 'd' } }))
    store.save(forkSaved); (await removeRegistryAgent(registry, forkSaved.agentId))
    // A fork of a row that was never drifted keeps its own folder.
    const forkFine = (await open('g', '%7', join(project, 'cli'), { forkedFrom: { agentId: 'someone-else', name: 'x' } }))

    const first = await repairClaudeCwd({ registry, stoppedAgents: store, log })
    expect(first).toEqual({ registry: 2, archived: 2 })
    expect(registry.byAgent(drifted.agentId)?.cwd).toBe(project)
    expect(registry.byAgent(forkLive.agentId)?.cwd).toBe(project)
    expect(registry.byAgent(forkFine.agentId)?.cwd).toBe(join(project, 'cli'))
    expect(registry.byAgent(renamed.agentId)?.cwd).toBe(join(project, 'cli'))
    expect(store.get(archivedRow.agentId)).toEqual({ ...archivedBefore, cwd: project })
    expect(store.get(forkSaved.agentId)?.cwd).toBe(project)
    expect(logs.filter((l) => l.includes("left as is")), logs.join("\n")).toHaveLength(1)
    expect(logs.filter((l) => l.includes('cwd repaired'))).toHaveLength(4)
    expect(logs.join('\n')).not.toContain(project)

    logs.length = 0
    expect(await repairClaudeCwd({ registry, stoppedAgents: store, log })).toEqual({ registry: 0, archived: 0 })
    expect(logs.filter((l) => l.includes('cwd repaired'))).toHaveLength(0)
    // Persisted, not just in memory.
    vi.resetModules()
    const { registry: reloaded } = await import('./registry.js')
    reloaded.load()
    expect(reloaded.byAgent(drifted.agentId)?.cwd).toBe(project)
  })

  it('does not touch rows without a transcript, of other engines, or whose transcript is gone', async () => {
    const { registry, store, repairClaudeCwd, project, open, bind, log } = await fixture()
    ;(await open('a', '%1', join(project, 'cli')))
    const codex = (await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%2' }], cwd: join(project, 'cli'), defaultName: 'codex' }))!
    const gone = (await bind((await open('c', '%3', project)), 'sess-c', [project]))
    registry.setCwd(gone.agentId, join(project, 'cli'))
    rmSync(gone.transcriptPath!)
    expect(await repairClaudeCwd({ registry, stoppedAgents: store, log })).toEqual({ registry: 0, archived: 0 })
    expect(registry.byAgent(codex.agentId)?.cwd).toBe(join(project, 'cli'))
    expect(registry.byAgent(gone.agentId)?.cwd).toBe(join(project, 'cli'))
  })

  it.skipIf(process.platform === 'win32')('a transcript that is not a regular file moves no row, live or stopped', () => {
    const path = join(projects, '-repo', 's.jsonl'); mkdirSync(dirname(path), { recursive: true }); notAFile(path)
    const run = inChild(`const { repairProjectCwds } = await src('lib/cwdRepair.ts'), moved = [], logs = []
      const row = (agentId) => ({ agentId, engine: 'claude', cwd: '/elsewhere', transcriptPath: args[0] })
      const summary = await repairProjectCwds({ log: (line) => logs.push(line),
        registry: { list: () => [row('live')], byAgent: () => undefined, setCwd: (id) => { moved.push(id); return true }, transaction: async (apply) => apply() },
        stoppedAgents: { list: () => [row('stopped')], patch: (id) => { moved.push(id); return true } } })
      say({ summary, moved, kept: logs.filter((line) => line.includes('left as is')).length })`, [path], 8_000)
    expect(run).toMatchObject({ ended: true, said: { summary: { registry: 0, archived: 0 }, moved: [], kept: 2 } })
  })
})

describe('repairProjectCwds on a folder whose computer may not answer', () => {
  /** A check that answers each folder as [answers] says, and records what it was asked. `missing` is one that answered
   *  and is not a folder but whose call did not fail with ENOENT: UNKNOWN on a local drive, EACCES, EPERM, a file. */
  const told = (answers: Record<string, FolderFinding>) => {
    const asked: string[] = []
    return { asked, checkFolder: async (path: string): Promise<FolderFinding> => { asked.push(path); return answers[path] ?? 'folder' } }
  }

  // Only ENOENT proves a folder is not there: a computer that does not answer, UNKNOWN on a local drive, EACCES, EPERM or a
  // file may be the very folder the transcript names, through a link or a mapping.
  it.each(['not-answering', 'missing'] as const)("a drifted row whose folder's check is %s is never rewritten or moved", async (answer) => {
    const { registry, store, repairClaudeCwd, project, open, bind, logs, log } = await fixture()
    const dead = join(project, 'cli')
    const live = await bind(await open('a', '%1', project), 'sess-a', [dead, project])
    registry.setCwd(live.agentId, dead)
    const saved = await bind(await open('b', '%2', project), 'sess-b', [dead, project])
    registry.setCwd(saved.agentId, dead)
    store.save(registry.byAgent(saved.agentId)!); await removeRegistryAgent(registry, saved.agentId)
    const savedBefore = store.get(saved.agentId)
    const setCwd = vi.spyOn(registry, 'setCwd')
    const patch = vi.spyOn(store, 'patch')

    const summary = await repairClaudeCwd({ registry, stoppedAgents: store, log, ...told({ [dead]: answer }) })
    expect(summary).toEqual({ registry: 0, archived: 0 })
    expect(registry.byAgent(live.agentId)?.cwd).toBe(dead)
    expect(store.get(saved.agentId)).toEqual(savedBefore)
    expect(setCwd).not.toHaveBeenCalled()
    expect(patch).not.toHaveBeenCalled()
    expect(logs.filter((l) => l.includes('cwd repaired'))).toEqual([])
  })

  it('a drifted row whose folder is gone (ENOENT) is moved as today, its folder never resolved', async () => {
    const resolved: string[] = []
    vi.doMock('node:fs', async (original) => {
      const fs = await original<typeof import('node:fs')>()
      const realpathSync = Object.assign((path: Parameters<typeof fs.realpathSync>[0], options?: Parameters<typeof fs.realpathSync>[1]) => {
        resolved.push(String(path))
        return fs.realpathSync(path, options)
      }, { native: fs.realpathSync.native })
      return { ...fs, realpathSync }
    })
    const { registry, repairClaudeCwd, store, project, open, bind, log } = await fixture()
    const gone = join(project, 'gone')
    const row = await bind(await open('a', '%1', project), 'sess-a', [gone, project])
    registry.setCwd(row.agentId, gone)

    const summary = await repairClaudeCwd({ registry, stoppedAgents: store, log, ...told({ [gone]: 'gone' }) })
    expect(summary).toEqual({ registry: 1, archived: 0 })
    expect(registry.byAgent(row.agentId)?.cwd).toBe(project)
    expect(resolved).not.toContain(gone)
  })

  // A folder that answers and cannot be resolved (EACCES on a folder above it, UNKNOWN through a link to a share) may be
  // the very folder the transcript names: only ENOENT changes a cwd.
  it('a drifted row whose folder answers but cannot be resolved otherwise than ENOENT is never moved', async () => {
    const locked = join(directory, 'repo', 'locked')
    vi.doMock('node:fs', async (original) => {
      const fs = await original<typeof import('node:fs')>()
      const realpathSync = Object.assign((path: Parameters<typeof fs.realpathSync>[0], options?: Parameters<typeof fs.realpathSync>[1]) => {
        if (String(path) === locked) throw Object.assign(new Error('denied'), { code: 'EACCES' })
        return fs.realpathSync(path, options)
      }, { native: fs.realpathSync.native })
      return { ...fs, realpathSync }
    })
    const { registry, store, repairClaudeCwd, project, open, bind, logs, log } = await fixture()
    const row = await bind(await open('a', '%1', project), 'sess-a', [locked, project])
    registry.setCwd(row.agentId, locked)

    expect(await repairClaudeCwd({ registry, stoppedAgents: store, log, ...told({ [locked]: 'folder' }) })).toEqual({ registry: 0, archived: 0 })
    expect(registry.byAgent(row.agentId)?.cwd).toBe(locked)
    expect(logs.filter((l) => l.includes('cwd repaired'))).toEqual([])
  })

  // The real check, as the start runs it: what tells ENOENT apart is its own.
  it.skipIf(process.platform === 'win32')('with the real check, a folder that is gone moves its row; one whose stat failed otherwise does not', async () => {
    const { registry, store, repairClaudeCwd, project, open, bind, logs, log } = await fixture()
    const file = join(directory, 'file')
    writeFileSync(file, '')
    const blocked = join(file, 'cli')
    const gone = join(project, 'gone')
    const kept = await bind(await open('a', '%1', project), 'sess-a', [blocked, project])
    registry.setCwd(kept.agentId, blocked)
    const moved = await bind(await open('b', '%2', project), 'sess-b', [gone, project])
    registry.setCwd(moved.agentId, gone)

    expect(await repairClaudeCwd({ registry, stoppedAgents: store, log })).toEqual({ registry: 1, archived: 0 })
    expect(registry.byAgent(kept.agentId)?.cwd).toBe(blocked)
    expect(registry.byAgent(moved.agentId)?.cwd).toBe(project)
    expect(logs.filter((l) => l.includes('cwd repaired'))).toHaveLength(1)
  })

  it("a fork whose folder's computer does not answer never inherits its source's move", async () => {
    const { registry, store, repairClaudeCwd, project, open, bind, log } = await fixture()
    const gone = join(project, 'gone')
    const source = await bind(await open('a', '%1', project), 'sess-a', [gone, project])
    registry.setCwd(source.agentId, gone)
    const dead = join(project, 'cli')
    const fork = await open('b', '%2', dead, { forkedFrom: { agentId: source.agentId, name: 'a' } })
    const check = told({ [gone]: 'gone', [dead]: 'not-answering' })

    expect(await repairClaudeCwd({ registry, stoppedAgents: store, log, ...check })).toEqual({ registry: 1, archived: 0 })
    expect(registry.byAgent(source.agentId)?.cwd).toBe(project)
    expect(registry.byAgent(fork.agentId)?.cwd).toBe(dead)
    expect(check.asked).toContain(dead)
  })

  // A row whose folder changed after the ask: resolved unasked, on a computer that does not answer, it held the start.
  it('a row whose folder was not asked is left as is, its folder never resolved', async () => {
    const resolved: string[] = []
    vi.doMock('node:fs', async (original) => {
      const fs = await original<typeof import('node:fs')>()
      const realpathSync = Object.assign((path: Parameters<typeof fs.realpathSync>[0], options?: Parameters<typeof fs.realpathSync>[1]) => {
        resolved.push(String(path))
        return fs.realpathSync(path, options)
      }, { native: fs.realpathSync.native })
      return { ...fs, realpathSync }
    })
    const { registry, store, repairClaudeCwd, project, open, bind, log } = await fixture()
    const cli = join(project, 'cli')
    const unasked = join(project, 'web')
    mkdirSync(unasked)
    const row = await bind(await open('a', '%1', project), 'sess-a', [cli, project])
    registry.setCwd(row.agentId, cli)
    const checkFolder = async (_: string): Promise<FolderAnswer> => { registry.setCwd(row.agentId, unasked); return 'folder' }

    expect(await repairClaudeCwd({ registry, stoppedAgents: store, log, checkFolder })).toEqual({ registry: 0, archived: 0 })
    expect(registry.byAgent(row.agentId)?.cwd).toBe(unasked)
    expect(resolved).not.toContain(unasked)
  })

  it('a fork follows its source as today only when its own folder answers or is gone; failed otherwise or never asked, it stays', async () => {
    const { registry, store, repairClaudeCwd, project, open, bind, logs, log } = await fixture()
    const gone = join(project, 'gone')
    const source = await bind(await open('a', '%1', project), 'sess-a', [gone, project])
    registry.setCwd(source.agentId, gone)
    const there = join(project, 'cli')
    const away = join(project, 'away')
    const locked = join(project, 'locked')
    const changed = join(project, 'changed')
    const answers = await open('b', '%2', there, { forkedFrom: { agentId: source.agentId, name: 'a' } })
    const missing = await open('c', '%3', away, { forkedFrom: { agentId: source.agentId, name: 'a' } })
    const failed = await open('d', '%4', locked, { forkedFrom: { agentId: source.agentId, name: 'a' } })
    const unasked = await open('e', '%5', join(project, 'web'), { forkedFrom: { agentId: source.agentId, name: 'a' } })
    const answered = told({ [gone]: 'gone', [there]: 'folder', [away]: 'gone', [locked]: 'missing' })
    // Its folder changed after the ask: the one it has now was never asked.
    const checkFolder = async (path: string): Promise<FolderFinding> => {
      if (path === join(project, 'web')) registry.setCwd(unasked.agentId, changed)
      return answered.checkFolder(path)
    }

    const summary = await repairClaudeCwd({ registry, stoppedAgents: store, log, checkFolder })
    expect(summary).toEqual({ registry: 3, archived: 0 })
    expect(registry.byAgent(answers.agentId)?.cwd).toBe(project)
    expect(registry.byAgent(missing.agentId)?.cwd).toBe(project)
    expect(registry.byAgent(failed.agentId)?.cwd).toBe(locked)
    expect(registry.byAgent(unasked.agentId)?.cwd).toBe(changed)
    expect(logs.filter((l) => l.includes('cwd repaired'))).toHaveLength(3)
  })

  it('a source whose folder failed otherwise than ENOENT is not moved, and its fork does not follow', async () => {
    const { registry, store, repairClaudeCwd, project, open, bind, logs, log } = await fixture()
    const locked = join(project, 'locked')
    const source = await bind(await open('a', '%1', project), 'sess-a', [locked, project])
    registry.setCwd(source.agentId, locked)
    const there = join(project, 'cli')
    const fork = await open('b', '%2', there, { forkedFrom: { agentId: source.agentId, name: 'a' } })

    expect(await repairClaudeCwd({ registry, stoppedAgents: store, log, ...told({ [locked]: 'missing', [there]: 'folder' }) })).toEqual({ registry: 0, archived: 0 })
    expect(registry.byAgent(source.agentId)?.cwd).toBe(locked)
    expect(registry.byAgent(fork.agentId)?.cwd).toBe(there)
    expect(logs.filter((l) => l.includes('cwd repaired'))).toEqual([])
  })

  it("a row named as its transcript's folder asks nothing", async () => {
    const { registry, store, repairClaudeCwd, project, open, bind, log } = await fixture()
    await bind(await open('a', '%1', project), 'sess-a', [project])
    const check = told({})

    expect(await repairClaudeCwd({ registry, stoppedAgents: store, log, ...check })).toEqual({ registry: 0, archived: 0 })
    expect(check.asked).toEqual([])
  })

  it('each folder is asked once, all at once', async () => {
    const { registry, store, repairClaudeCwd, project, open, bind, log } = await fixture()
    const cli = join(project, 'cli')
    const web = join(project, 'web')
    for (const [id, pane] of [['a', '%1'], ['b', '%2']] as const) {
      const row = await bind(await open(id, pane, project), `sess-${id}`, [cli, project])
      registry.setCwd(row.agentId, cli)
    }
    const saved = await bind(await open('c', '%3', project), 'sess-c', [web, project])
    registry.setCwd(saved.agentId, web)
    store.save(registry.byAgent(saved.agentId)!); await removeRegistryAgent(registry, saved.agentId)
    const asked: string[] = []
    const settle: Array<() => void> = []
    const checkFolder = (path: string) => new Promise<FolderFinding>((resolve) => { asked.push(path); settle.push(() => resolve('gone')) })

    const repair = repairClaudeCwd({ registry, stoppedAgents: store, log, checkFolder })
    await new Promise(setImmediate)
    expect(asked.toSorted()).toEqual([cli, web].toSorted())
    for (const answer of settle) answer()
    expect(await repair).toEqual({ registry: 2, archived: 1 })
  })
})
