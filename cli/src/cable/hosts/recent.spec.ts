// The conversations written to in the last day, for Chief (recent.ts): the real finders over made-up stores in a temporary folder, with
// watches that are made up. Every id, name and word is made up.
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openclawAgentDb } from '../../engines/openclaw/contract.js'
import { externalProviders, type ExternalPaths } from '../../lib/sessionSearch/externals/index.js'
import { cursorBucket } from '../../lib/sessionSearch/externals/cursor.js'
import { piSessionFolder } from '../../lib/sessionSearch/externals/pi.js'
import type { ExternalProvider } from '../../lib/sessionSearch/externals/types.js'
import { closeSqliteHandles } from '../../lib/sqliteBuiltin.js'
import { fixtureStore } from '../../testing/fixtureStore.js'
import { observedAgentId } from './observed.js'
import { openRecent, type Recent } from './recent.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const realTimeout = setTimeout
const UUIDS = ['6c3b2a1d-0e9f-4a8b-9c7d-6e5f4a3b2c1d', '7d4c3b2e-1f0a-4b9c-8d7e-6f5a4b3c2d1e']
let base: string, paths: ExternalPaths, opened: Recent[], logged: string[], own: Array<{ engine: string; sessionId?: string; earlierSessionIds?: string[] }>
/** The lists asked for, by engine, how many are under way, how often it told of a change, and each watch that is held. */
let lists: string[], under: number, told: number, watches: Array<{ folder: string; changed: (file?: string) => void }>
/** Finders that a case has in place of the real ones. */
let instead: Partial<Record<string, ExternalProvider['scan']>>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  base = realpathSync(mkdtempSync(join(tmpdir(), 'recent-')))
  const at = (name: string): string => join(base, name)
  paths = {
    claudeProjectsDir: at('claude'), codexHome: at('codex'), cursorConfigDir: at('cursor'), cursorDataDir: at('cursor'), grokHome: at('grok'), copilotHome: at('copilot'),
    opencodeDb: at('opencode/opencode.db'), kiloDb: at('kilo/kilo.db'), hermesRoot: at('hermes'), devinHome: at('devin'), piAgentDir: at('pi'), commandcodeHome: at('commandcode'),
    museHome: at('muse'), agyHome: at('agy'), openclawStateDir: at('openclaw'),
  }
  opened = []; logged = []; own = []; lists = []; under = 0; told = 0; watches = []; instead = {}
})
afterEach(() => {
  for (const one of opened) one.close()
  vi.useRealTimers()
  closeSqliteHandles()
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  expect(logged.filter((line) => /garden|shed|talk|ses_|recent-|[\\/]/.test(line))).toEqual([])
})

/** What is under way has landed. */
async function settle(): Promise<void> {
  for (let quiet = 0; quiet < 8;) {
    await new Promise((resolve) => { realTimeout(resolve, 2) })
    await vi.advanceTimersByTimeAsync(0)
    quiet = under > 0 ? 0 : quiet + 1
  }
}
async function open(platform: NodeJS.Platform = 'darwin'): Promise<Recent> {
  const providers = externalProviders(paths).map((provider): ExternalProvider => ({
    ...provider,
    scan: async (ctx) => {
      lists.push(provider.engine)
      const by = instead[provider.engine]
      if (by) return by(ctx)
      under++
      try { return await provider.scan(ctx) } finally { under-- }
    },
  }))
  const recent = openRecent({
    paths, providers, dataDir: join(base, 'data'), platform, own: () => own,
    watch: ([folder], changed) => {
      const one = { folder, changed }
      watches.push(one)
      return () => { watches = watches.filter((each) => each !== one) }
    },
    log: (line) => { logged.push(line) }, changed: () => { told++ },
  })
  opened.push(recent)
  await settle()
  return recent
}
/** The next scan of this computer's processes. */
async function scan(recent: Recent): Promise<void> {
  const done = recent.scanned()
  await settle()
  await done
}
const soon = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); await settle() }
/** [name] changed in [folder], as its watch says. */
const change = async (folder: string, name?: string): Promise<void> => {
  for (const one of watches.filter((each) => each.folder === folder)) one.changed(name)
  await settle()
}

const piFolder = (cwd: string): string => join(paths.piAgentDir, 'sessions', piSessionFolder(cwd))
/** A conversation of Pi's, last written to at [at]. */
function talk(id: string, { cwd = '/work/garden', at = Date.now() } = {}): string {
  const folder = piFolder(cwd), path = join(folder, `2026_${id}.jsonl`)
  mkdirSync(folder, { recursive: true })
  writeFileSync(path, [{ type: 'session', version: 3, id, cwd }, { type: 'message', message: { role: 'user', timestamp: at, content: 'made up' } }]
    .map((row) => `${JSON.stringify(row)}\n`).join(''))
  return path
}
const said = (recent: Recent): string[] => recent.list().map(({ sessionId }) => sessionId!)

describe('what is listed', () => {
  it('one written to now, idle, at rest and with no path', async () => {
    talk('talk-1', { at: Date.now() - HOUR })
    const recent = await open(), id = observedAgentId('pi', 'talk-1')
    expect(recent.list()).toEqual([{
      id, engine: 'pi', sessionId: 'talk-1', cwd: '/work/garden', name: 'garden', host: 'terminal', app: 'terminal', state: 'idle', resting: true,
      lastActivityAt: Date.now() - HOUR, unseenDone: false,
    }])
    expect(told).toBeGreaterThan(0)
  })

  it('none of two days ago, and one until a day after it was last written to', async () => {
    talk('talk-old', { at: Date.now() - 2 * DAY })
    talk('talk-1', { at: Date.now() - DAY + HOUR })
    const recent = await open()
    expect(said(recent)).toEqual(['talk-1'])
    vi.setSystemTime(Date.now() + HOUR - 1)
    expect(said(recent)).toHaveLength(1)
    vi.setSystemTime(Date.now() + 1)
    expect(said(recent)).toEqual([])
  })

  it('none of Harness\'s own, by any id it had, nor what runs in its data folder', async () => {
    talk('talk-1')
    talk('talk-2')
    talk('talk-3', { cwd: join(base, 'data', 'mind') })
    own = [{ engine: 'pi', sessionId: 'talk-1' }, { engine: 'kilo', sessionId: 'talk-2' }, { engine: 'pi' }]
    instead.hermes = async () => [{ sessionId: 'talk-5', engine: 'hermes', cwd: '/work/shed', origin: 'terminal', title: '', mtime: Date.now(), transcriptPath: null, aliases: ['talk-4'] }]
    const recent = await open()
    expect(said(recent).sort()).toEqual(['talk-2', 'talk-5'])
    own.push({ engine: 'hermes', sessionId: 'talk-4' })
    expect(said(recent)).toEqual(['talk-2'])
    // One that an agent had before it began another.
    own.push({ engine: 'pi', sessionId: 'talk-9', earlierSessionIds: ['talk-2'] })
    expect(said(recent)).toEqual([])
  })

  it('the newest fifty', async () => {
    for (let n = 1; n <= 52; n++) talk(`talk-${n}`, { at: Date.now() - n * MINUTE })
    const ids = said(await open())
    expect(ids).toHaveLength(50)
    expect([ids[0], ids[49]]).toEqual(['talk-1', 'talk-50'])
  })

  it('of each engine whose store alone tells: on Windows Agy and Cursor too', async () => {
    const now = Date.now()
    talk('talk-1')
    for (const [engine, db] of [['kilo', paths.kiloDb], ['opencode', paths.opencodeDb]] as const) {
      mkdirSync(dirname(db), { recursive: true })
      fixtureStore(db, OPENCODE, `INSERT INTO session VALUES ('ses_${engine}', '/work/garden', NULL, NULL, 'Shed', ${now}), ('ses_run', '/work/garden', NULL, '[{"permission":"question","action":"deny"}]', '', ${now})`,
        `INSERT INTO message VALUES ('m1', 'ses_${engine}', ${now}), ('m2', 'ses_run', ${now})`).close()
    }
    mkdirSync(paths.hermesRoot)
    fixtureStore(join(paths.hermesRoot, 'state.db'), HERMES, `INSERT INTO sessions VALUES ('20261231_080000_abc123', 'cli', ${now / 1_000}, '/work/garden'), ('20261231_080000_abc124', 'cron', ${now / 1_000}, '/work/garden')`,
      `INSERT INTO messages VALUES ('20261231_080000_abc123', ${now / 1_000}), ('20261231_080000_abc124', ${now / 1_000})`).close()
    const openclaw = openclawAgentDb(paths.openclawStateDir, 'main'), recorded = join(import.meta.dirname, '../../engines/openclaw/__fixtures__')
    mkdirSync(dirname(openclaw), { recursive: true })
    fixtureStore(openclaw, readFileSync(join(recorded, 'schema.sql'), 'utf8'), readFileSync(join(recorded, 'plain.sql'), 'utf8'), `UPDATE session_nodes SET last_activity_at = ${now}`).close()
    const agyLog = join(paths.agyHome, 'brain', UUIDS[0], '.system_generated', 'logs'), cursorChat = join(paths.cursorConfigDir, 'chats', cursorBucket('/work/garden'), UUIDS[1])
    for (const folder of [agyLog, join(paths.agyHome, 'presence'), cursorChat]) mkdirSync(folder, { recursive: true })
    writeFileSync(join(agyLog, 'transcript_full.jsonl'), '{}\n')
    writeFileSync(join(paths.agyHome, 'presence', `${UUIDS[0]}.lock`), '')
    writeFileSync(join(paths.agyHome, 'history.jsonl'), `${JSON.stringify({ conversationId: UUIDS[0], workspace: '/work/garden' })}\n`)
    writeFileSync(join(cursorChat, 'store.db'), '')
    writeFileSync(join(cursorChat, 'meta.json'), JSON.stringify({ createdAtMs: 1, hasConversation: true, updatedAtMs: now, cwd: '/work/garden' }))
    const engines = async (platform: NodeJS.Platform): Promise<string[]> => (await open(platform)).list().map(({ engine, resting }) => `${engine}${resting ? '' : ' runs'}`).sort()
    expect(await engines('darwin')).toEqual(['hermes', 'kilo', 'openclaw', 'opencode', 'pi'])
    expect(await engines('linux')).toEqual(['hermes', 'kilo', 'openclaw', 'opencode', 'pi'])
    expect(await engines('win32')).toEqual(['agy', 'cursor', 'hermes', 'kilo', 'openclaw', 'opencode', 'pi'])
    expect(lists).not.toContain('claude')
    expect(logged).toEqual([])
  })
})

const OPENCODE = 'CREATE TABLE session (id TEXT, directory TEXT, parent_id TEXT, permission TEXT, title TEXT, time_updated INTEGER); CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER)'
const HERMES = 'CREATE TABLE sessions (id TEXT, source TEXT, started_at REAL, cwd TEXT); CREATE TABLE messages (session_id TEXT, timestamp REAL)'

describe('when a list is asked for', () => {
  const ofPi = (): number => lists.filter((engine) => engine === 'pi').length

  it('once at the start, and at rest never again', async () => {
    talk('talk-1')
    const recent = await open(), before = [...lists]
    expect([...before].sort()).toEqual(['hermes', 'kilo', 'openclaw', 'opencode', 'pi'])
    for (let n = 0; n < 5; n++) { await soon(MINUTE); await scan(recent) }
    expect(lists).toEqual(before)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('of the store that changed alone, once a minute at most, and once more after its last change', async () => {
    talk('talk-1')
    const recent = await open()
    await soon(MINUTE)
    talk('talk-2', { cwd: '/work/shed' })
    await change(join(paths.piAgentDir, 'sessions'), piSessionFolder('/work/shed'))
    expect(said(recent).sort()).toEqual(['talk-1', 'talk-2'])
    expect([ofPi(), lists.length]).toEqual([2, 6])
    // What its new folder has is watched from now on.
    for (let n = 0; n < 20; n++) await change(piFolder('/work/shed'), 'made-up.jsonl')
    await soon(MINUTE - 1)
    expect(ofPi()).toBe(2)
    await soon(1)
    expect(ofPi()).toBe(3)
    await soon(MINUTE)
    expect(ofPi()).toBe(4)
    await soon(10 * MINUTE)
    expect([ofPi(), lists.length]).toEqual([4, 8])
  })

  it('a look that names no change is one list', async () => {
    talk('talk-1')
    await open()
    await soon(MINUTE)
    await change(piFolder('/work/garden'))
    await soon(5 * MINUTE)
    expect(ofPi()).toBe(2)
  })

  it('a store\'s own files alone say that it changed', async () => {
    mkdirSync(dirname(paths.kiloDb))
    fixtureStore(paths.kiloDb, OPENCODE).close()
    await open()
    const folder = dirname(paths.kiloDb)
    expect(watches.map((one) => one.folder)).toEqual([folder])
    await soon(MINUTE)
    lists.length = 0
    for (const name of ['kilo.db-shm', 'log', 'auth.json']) await change(folder, name)
    expect(lists).toEqual([])
    await change(folder, 'kilo.db-wal')
    expect(lists).toEqual(['kilo'])
  })

  it('no more folders are watched than thirty-two, those of the newest', async () => {
    for (let n = 1; n <= 40; n++) talk(`talk-${n}`, { cwd: `/work/garden-${n}`, at: Date.now() - n * MINUTE })
    await open()
    expect(watches).toHaveLength(32)
    expect(watches.map(({ folder }) => folder)).toEqual(expect.arrayContaining([join(paths.piAgentDir, 'sessions'), piFolder('/work/garden-1'), piFolder('/work/garden-31')]))
  })

  it('a store that comes later is found by the next scan, and one that is made anew', async () => {
    const recent = await open()
    expect(watches).toEqual([])
    await soon(MINUTE)
    talk('talk-1')
    await scan(recent)
    expect(said(recent)).toEqual(['talk-1'])
    const held = [...watches]
    expect(held).toHaveLength(2)
    await soon(MINUTE)
    rmSync(paths.piAgentDir, { recursive: true })
    talk('talk-2')
    await scan(recent)
    expect(said(recent)).toEqual(['talk-2'])
    expect(watches).toHaveLength(2)
    expect(watches.filter((one) => held.includes(one))).toEqual([])
  })
})

describe('what fails', () => {
  it('a store that breaks has its rows of before, one line says so, and the others stay', async () => {
    talk('talk-1')
    mkdirSync(dirname(paths.kiloDb))
    fixtureStore(paths.kiloDb, OPENCODE, `INSERT INTO session VALUES ('ses_1', '/work/garden', NULL, NULL, '', ${Date.now()})`, `INSERT INTO message VALUES ('m1', 'ses_1', ${Date.now()})`).close()
    const recent = await open()
    expect(said(recent)).toHaveLength(2)
    await soon(MINUTE)
    closeSqliteHandles()
    writeFileSync(paths.kiloDb, 'no store at all '.repeat(400))
    await change(dirname(paths.kiloDb), 'kilo.db')
    expect(said(recent).sort()).toEqual(['ses_1', 'talk-1'])
    for (let n = 0; n < 5; n++) { await soon(MINUTE); await change(dirname(paths.kiloDb), 'kilo.db') }
    expect(logged).toEqual([expect.stringMatching(/^\[device\] recent · kilo not read · \w+$/)])
  })

  it('one that is locked as it is first asked is asked once more, and no more than that', async () => {
    let fails = 1
    instead.kilo = async () => {
      if (fails-- > 0) throw new RangeError('/work/garden')
      return [{ sessionId: 'ses_1', engine: 'kilo', cwd: '/work/garden', origin: 'terminal', title: '', mtime: Date.now(), transcriptPath: null }]
    }
    const recent = await open()
    expect(recent.list()).toEqual([])
    await soon(MINUTE)
    expect(said(recent)).toEqual(['ses_1'])
    fails = 100
    lists.length = 0
    const other = await open()
    for (let n = 0; n < 5; n++) await soon(MINUTE)
    expect(other.list()).toEqual([])
    expect(lists.filter((engine) => engine === 'kilo')).toHaveLength(2)
    expect(logged).toEqual(Array(2).fill('[device] recent · kilo not read · RangeError'))
  })

  it('one that never answers keeps none of the others, and a scan waits for it five seconds', async () => {
    talk('talk-1')
    instead.kilo = () => new Promise(() => {})
    const recent = await open()
    expect(said(recent)).toEqual(['talk-1'])
    let isDone = false
    void recent.scanned().then(() => { isDone = true })
    await soon(4_999)
    expect(isDone).toBe(false)
    await soon(1)
    expect(isDone).toBe(true)
  })
})

describe('as it closes', () => {
  it('no watch, timer or row is left, and what lands later changes nothing', async () => {
    talk('talk-1')
    const recent = await open()
    await scan(recent)
    await change(piFolder('/work/garden'), 'made-up.jsonl')
    expect(vi.getTimerCount()).toBe(1)
    let answer = (_: never[]): void => {}
    instead.pi = () => new Promise((resolve) => { answer = resolve })
    await soon(MINUTE)
    const { length } = lists, before = told, late = watches.map(({ changed }) => changed)
    expect(late.length).toBeGreaterThan(0)
    recent.close()
    expect([watches, vi.getTimerCount(), recent.list()]).toEqual([[], 0, []])
    answer([])
    for (const changed of late) changed()
    await scan(recent)
    await soon(10 * MINUTE)
    expect([lists.length, told, watches, recent.list(), vi.getTimerCount()]).toEqual([length, before, [], [], 0])
  })
})
