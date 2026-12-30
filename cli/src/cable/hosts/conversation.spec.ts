/** Whether an agent outside Harness is the person's own, over homes made up in a temporary folder. Every id and word is made up. */
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ENGINES } from '../../engines/types.js'
import type { ExternalPaths } from '../../lib/sessionSearch/externals/index.js'
import { cursorBucket } from '../../lib/sessionSearch/externals/cursor.js'
import { closeSqliteHandles } from '../../lib/sqliteBuiltin.js'
import { fixtureStore } from '../../testing/fixtureStore.js'
import { notAFile } from '../../testing/notAFile.js'
import { conversations, type OutsideAgent, type Verdict } from './conversation.js'

const posix = process.platform !== 'win32'
const ID = '11111111-2222-4333-8444-555555555555'
const OTHER = '66666666-7777-4888-8999-000000000000'

let base = '', data = '', work = ''
let paths: ExternalPaths
let logged: string[]
let ask: (agent: OutsideAgent) => Promise<Verdict>

const codexHome = () => join(base, '.codex')
const projects = () => join(base, '.claude', 'projects')

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'conversation-')))
  data = join(base, '.harness')
  work = join(base, 'letters')
  for (const folder of [data, work, projects(), codexHome()]) mkdirSync(folder, { recursive: true, mode: 0o755 })
  const home = (name: string): string => { mkdirSync(join(base, name), { mode: 0o755 }); return join(base, name) }
  paths = {
    claudeProjectsDir: projects(), codexHome: codexHome(), cursorConfigDir: home('cursor-config'), cursorDataDir: home('cursor-data'),
    grokHome: home('grok'), copilotHome: home('copilot'), opencodeDb: join(home('opencode'), 'opencode.db'), kiloDb: join(home('kilo'), 'kilo.db'),
    hermesRoot: home('hermes'), devinHome: home('devin'), piAgentDir: home('pi'), commandcodeHome: home('commandcode'), museHome: home('muse'),
    agyHome: home('agy'), openclawStateDir: home('openclaw'),
  }
  logged = []
  ask = conversations({
    paths, places: { claude: { roots: () => [projects()] }, codex: { roots: () => [codexHome()] } }, dataDir: data, log: (line) => logged.push(line),
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  closeSqliteHandles()
  rmSync(base, { recursive: true, force: true })
})

function put(path: string, ...rows: unknown[]): string {
  mkdirSync(dirname(path), { recursive: true, mode: 0o755 })
  writeFileSync(path, rows.map((row) => `${typeof row === 'string' ? row : JSON.stringify(row)}\n`).join(''))
  return path
}

const claudeRow = (over: object = {}) => ({ type: 'user', sessionId: ID, cwd: work, entrypoint: 'cli', isSidechain: false, message: { role: 'user', content: 'water the plants' }, ...over })
const claudeFile = (over: object = {}, name = `${ID}.jsonl`) => put(join(projects(), 'letters', name), { type: 'mode', sessionId: ID }, claudeRow(over))
const codexRow = (over: object = {}) => ({ type: 'session_meta', payload: { id: ID, cwd: work, source: 'cli', ...over } })
const codexFile = (over: object = {}) => put(join(codexHome(), 'sessions', '2026', '12', '30', `rollout-2026-12-30T10-00-00-${ID}.jsonl`), codexRow(over))

const agent = (engine: string, over: Partial<OutsideAgent> = {}): OutsideAgent => ({ engine, session: ID, folder: work, hasTerminal: true, ...over })
const claude = (over: Partial<OutsideAgent> = {}) => agent('claude', { path: over.path ?? claudeFile(), ...over })

const OUT: Verdict = { told: null }
const state = (): Verdict => ({ told: { folder: work } })
const words = (path: string): Verdict => ({ told: { folder: work, path } })
const inStore = (store: string): Verdict => ({ told: { folder: work, store } })

describe('a real path inside this engine\'s own homes', () => {
  it('its words are read where it lies in one', async () => {
    const path = claudeFile()
    expect(await ask(claude({ path }))).toEqual(words(path))
    expect(logged).toEqual([])
  })

  it('outside them, in another engine\'s, or told by no whole path, its state alone', async () => {
    const outside = put(join(base, 'elsewhere', `${ID}.jsonl`), claudeRow())
    const codexs = put(join(codexHome(), 'sessions', `${ID}.jsonl`), claudeRow())
    for (const path of [outside, codexs, join(projects(), '..', '..', 'elsewhere', `${ID}.jsonl`), `letters/${ID}.jsonl`]) expect(await ask(claude({ path }))).toEqual(state())
  })

  it.skipIf(!posix)('a link is judged by where it ends', async () => {
    const real = claudeFile()
    const within = join(projects(), 'letters', 'link.jsonl')
    symlinkSync(real, within)
    expect(await ask(claude({ path: within }))).toEqual(words(real))
    const outside = put(join(base, 'elsewhere', `${ID}.jsonl`), claudeRow())
    const out = join(projects(), 'letters', 'out.jsonl')
    symlinkSync(outside, out)
    expect(await ask(claude({ path: out }))).toEqual(state())
    // The home itself may be one.
    const moved = join(base, 'moved')
    renameSync(projects(), moved)
    symlinkSync(moved, projects())
    expect(await ask(claude({ path: join(projects(), 'letters', `${ID}.jsonl`) }))).toEqual(words(join(moved, 'letters', `${ID}.jsonl`)))
  })

  it.skipIf(!posix)('a home others may write to is none, but on a system that names no owner', async () => {
    const path = claudeFile()
    // A group is only the user's own on many Linux systems (chief/listen/own/owner.spec.ts).
    for (const mode of [0o777, 0o757]) {
      chmodSync(projects(), mode)
      expect(await ask(claude({ path }))).toEqual(state())
    }
    vi.spyOn(process as { getuid: unknown }, 'getuid', 'get').mockReturnValue(undefined)
    expect(await ask(claude({ path }))).toEqual(words(path))
  })
})

describe('a regular file of this user\'s', () => {
  it.skipIf(!posix)('a pipe is none', async () => {
    const path = claudeFile()
    notAFile(path)
    expect(await ask(claude({ path }))).toEqual(state())
  })

  it('nor is a folder', async () => {
    mkdirSync(join(projects(), 'letters', `${ID}.jsonl`), { recursive: true })
    expect(await ask(claude({ path: join(projects(), 'letters', `${ID}.jsonl`) }))).toEqual(state())
  })

  it.skipIf(!posix)('another\'s is not read, a store as little, and what was refused is counted once each, with no path', async () => {
    const path = claudeFile()
    kiloStore({})
    const kilo = agent('kilo', { session: 'ses_a' })
    expect(await ask(kilo)).toEqual(inStore(paths.kiloDb))
    vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
    for (let i = 0; i < 3; i++) {
      expect(await ask(claude({ path }))).toEqual(state())
      expect(await ask(kilo)).toEqual(state())
    }
    expect(logged).toEqual(['[device] outside conversations not read: 1 another user\'s', '[device] outside conversations not read: 2 another user\'s'])
  })

  it.skipIf(!posix)('nor is another\'s in a home of this user\'s', async () => {
    const path = claudeFile()
    kiloStore({})
    const mine = process.getuid!()
    for (const one of [claude({ path }), agent('kilo', { session: 'ses_a' })]) {
      // The home is asked about first.
      vi.spyOn(process, 'getuid').mockReturnValueOnce(mine).mockReturnValue(mine + 1)
      expect(await ask(one)).toEqual(state())
      vi.restoreAllMocks()
    }
  })

  it.skipIf(!posix || process.getuid?.() === 0)('one that can\'t be opened now is asked again', async () => {
    const path = claudeFile()
    chmodSync(path, 0)
    expect(await ask(claude({ path }))).toEqual({ ...state(), again: true })
    expect(logged).toEqual(['[device] outside conversations not read: 1 not opened (EACCES)'])
  })
})

it('is the conversation told, or its words are not read', async () => {
  const path = claudeFile({ sessionId: OTHER })
  expect(await ask(claude({ path }))).toEqual(state())
  expect(await ask(claude({ path, session: OTHER }))).toEqual(words(path))
})

describe('its folder', () => {
  it('is its own head\'s where a hook told none', async () => {
    const path = claudeFile()
    expect(await ask(claude({ path, folder: undefined }))).toEqual(words(path))
  })

  it('is its own head\'s too where its mark is not known', async () => {
    expect(await ask(claude({ path: claudeFile({ entrypoint: 'made-up' }), folder: undefined }))).toEqual(state())
    expect(await ask(claude({ path: claudeFile({ entrypoint: 'made-up', cwd: data }), folder: undefined }))).toEqual(OUT)
  })

  it('known by nobody, it is left out', async () => {
    expect(await ask(claude({ path: claudeFile({ cwd: undefined }), folder: undefined }))).toEqual(OUT)
    expect(await ask(agent('amp', { folder: 'letters' }))).toEqual(OUT)
  })

  it('in Harness\'s own data folder it is left out, whichever of the two says so', async () => {
    const made = join(data, 'chief', 'made-up')
    expect(await ask(claude({ folder: made }))).toEqual(OUT)
    expect(await ask(claude({ path: claudeFile({ cwd: made }) }))).toEqual(OUT)
    expect(await ask(claude({ folder: data }))).toEqual(OUT)
    // Beside it is none of it.
    expect(await ask(claude({ path: claudeFile({ cwd: `${data}-letters` }), folder: undefined }))).toMatchObject({ told: { folder: `${data}-letters` } })
  })

  it.skipIf(!posix)('through a link into the data folder too', async () => {
    mkdirSync(join(data, 'one-shot'))
    symlinkSync(join(data, 'one-shot'), join(base, 'short'))
    expect(await ask(claude({ folder: join(base, 'short') }))).toEqual(OUT)
  })
})

describe('a head not written yet', () => {
  it('is asked for again as the file grows', async () => {
    const path = join(projects(), 'letters', `${ID}.jsonl`)
    mkdirSync(dirname(path))
    expect(await ask(claude({ path }))).toEqual({ ...state(), again: true })
    put(path)
    expect(await ask(claude({ path }))).toEqual({ ...state(), again: true })
    const line = `${JSON.stringify(claudeRow())}\n`
    writeFileSync(path, line.slice(0, 40))
    expect(await ask(claude({ path }))).toEqual({ ...state(), again: true })
    // With no folder told there is nothing to list yet.
    expect(await ask(claude({ path, folder: undefined }))).toEqual({ ...OUT, again: true })
    appendFileSync(path, line.slice(40))
    expect(await ask(claude({ path }))).toEqual(words(path))
    expect(await ask(claude({ path, folder: undefined }))).toEqual(words(path))
    expect(logged).toEqual([])
  })

  it('is looked for in the head alone, never through the file', async () => {
    const long = { type: 'user', message: 'x'.repeat(1024 * 1024) }
    const path = put(join(projects(), 'letters', `${ID}.jsonl`), long, claudeRow())
    expect(await ask(claude({ path }))).toEqual(words(path))
    put(path, long, long, long, long, claudeRow())
    expect(await ask(claude({ path }))).toEqual(state())
  })
})

describe('nobody is at a run of a script\'s or another agent\'s', () => {
  it.each([
    ['cli', 'words'], ['claude-desktop', 'words'], ['claude-vscode', 'words'],
    ['sdk-cli', 'out'], ['sdk-ts', 'out'], ['sdk-py', 'out'], ['mcp', 'out'], ['made-up', 'state'],
  ])('Claude Code, by its entrypoint: %s: %s', async (entrypoint, is) => {
    const path = claudeFile({ entrypoint })
    expect(await ask(claude({ path }))).toEqual(is === 'words' ? words(path) : is === 'out' ? OUT : state())
  })

  it('Claude Code\'s sub-agent, whose head has its parent\'s id', async () => {
    expect(await ask(claude({ path: claudeFile({ isSidechain: true }, 'agent-a.jsonl') }))).toEqual(OUT)
  })

  it.each([
    ['cli', 'words'], ['vscode', 'words'], ['exec', 'out'], ['mcp', 'out'], [{ subagent: { thread_spawn: { parent_thread_id: OTHER } } }, 'out'],
    ['unknown', 'state'], [undefined, 'state'],
  ])('Codex, by its source: %j: %s', async (source, is) => {
    const path = codexFile({ source })
    expect(await ask(agent('codex', { path }))).toEqual(is === 'words' ? words(path) : is === 'out' ? OUT : state())
  })

  it('Codex, whose file lies in its home, but where it keeps no conversations', async () => {
    expect(await ask(agent('codex', { path: put(join(codexHome(), 'notes', `${ID}.jsonl`), codexRow()) }))).toEqual(state())
  })

  it('Command Code\'s, by the record beside its file', async () => {
    const path = put(join(paths.commandcodeHome, 'projects', 'letters', `${ID}.jsonl`), { type: 'session', version: 3, id: ID, cwd: work, timestamp: '2026-12-30T10:00:00.000Z' })
    const beside = path.replace('.jsonl', '.meta.json')
    // With no such record it may be either.
    expect(await ask(agent('commandcode', { path, hasTerminal: false }))).toEqual(state())
    put(beside, { title: 'plants' })
    expect(await ask(agent('commandcode', { path, hasTerminal: false }))).toEqual(words(path))
    put(beside, { entrypoint: 'print' })
    expect(await ask(agent('commandcode', { path }))).toEqual(OUT)
    // A file of before that has no head: Command Code writes it anew as it is opened.
    put(path, { type: 'message' })
    expect(await ask(agent('commandcode', { path }))).toEqual({ ...state(), again: true })
  })

  it('Copilot\'s, by the client and by whom it was started', async () => {
    const path = join(paths.copilotHome, 'session-state', ID, 'events.jsonl')
    const start = (over: object = {}) => put(path, { type: 'session.start', data: { sessionId: ID, context: { cwd: work }, ...over } })
    const yaml = (...lines: string[]) => put(join(dirname(path), 'workspace.yaml'), ...lines)
    start()
    yaml(`cwd: ${work}`, 'client_name: github/cli')
    expect(await ask(agent('copilot', { path, folder: undefined }))).toEqual(words(path))
    expect(await ask(agent('copilot', { path, hasTerminal: false }))).toEqual(state())
    yaml('client_name: vscode-agent-host')
    expect(await ask(agent('copilot', { path, folder: undefined, hasTerminal: false }))).toEqual(words(path))
    yaml('client_name: sdk')
    expect(await ask(agent('copilot', { path }))).toEqual(OUT)
    yaml('mc_task_id: made-up')
    expect(await ask(agent('copilot', { path }))).toEqual(OUT)
    yaml('client_name: github/cli')
    start({ detachedFromSpawningParentSessionId: OTHER })
    expect(await ask(agent('copilot', { path }))).toEqual(OUT)
    start({ sessionId: OTHER })
    expect(await ask(agent('copilot', { path }))).toEqual(state())
  })

  it('Grok\'s, by the records beside its file', async () => {
    const path = put(join(paths.grokHome, 'sessions', 'letters', ID, 'updates.jsonl'), { method: 'session/update' })
    const summary = (over: object = {}) => put(join(dirname(path), 'summary.json'), { info: { id: ID, cwd: work }, ...over })
    const context = (over: object = {}) => put(join(dirname(path), 'prompt_context.json'), { audience: 'primary', is_non_interactive: false, ...over })
    summary()
    expect(await ask(agent('grok', { path }))).toEqual({ ...state(), again: true })
    context()
    expect(await ask(agent('grok', { path, folder: undefined, hasTerminal: false }))).toEqual(words(path))
    for (const over of [{ is_non_interactive: true }, { audience: 'subagent' }]) {
      context(over)
      expect(await ask(agent('grok', { path }))).toEqual(OUT)
    }
    context()
    for (const over of [{ hidden: true }, { session_kind: 'subagent_fork' }]) {
      summary(over)
      expect(await ask(agent('grok', { path }))).toEqual(OUT)
    }
    summary({ info: { id: OTHER, cwd: work } })
    expect(await ask(agent('grok', { path }))).toEqual(state())
  })

  it('Muse\'s sub-agent, and its own past what it writes first', async () => {
    const row = (id: string) => ({ stream: { kind: 'session', id }, payload: { kind: 'metadata', record: { workspace_root: work } } })
    const folder = join(paths.museHome, 'sessions', '2026', '12', '30', ID)
    const path = put(join(folder, 'session.jsonl'), { retained_frame: 'session_permission_transaction', children: [] }, row(ID))
    expect(await ask(agent('muse', { path, folder: undefined }))).toEqual(words(path))
    const child = put(join(folder, 'subagent', OTHER, 'session.jsonl'), row(OTHER))
    expect(await ask(agent('muse', { path: child, session: OTHER }))).toEqual(OUT)
  })

  it('Agy\'s sub-agent, which has no lock', async () => {
    const path = put(join(paths.agyHome, 'brain', ID, '.system_generated', 'logs', 'transcript_full.jsonl'), { step_index: 0, type: 'USER_INPUT' })
    expect(await ask(agent('agy', { path }))).toEqual(OUT)
    put(join(paths.agyHome, 'presence', `${ID}.lock`))
    // One that no folder's record names may be a script's.
    expect(await ask(agent('agy', { path, hasTerminal: false }))).toEqual(state())
    expect(await ask(agent('agy', { path }))).toEqual(words(path))
    put(join(paths.agyHome, 'cache', 'last_conversations.json'), { [work]: ID })
    expect(await ask(agent('agy', { path, folder: undefined, hasTerminal: false }))).toEqual(words(path))
    expect(await ask(agent('agy', { path, session: OTHER }))).toEqual(state())
  })
})

const table = (name: string, columns: string, ...rows: string[]): string[] => [`CREATE TABLE ${name} (${columns})`, ...rows.map((row) => `INSERT INTO ${name} VALUES (${row})`)]
const quoted = (value: string | null | undefined): string => value ? `'${value}'` : 'NULL'
const DENIES = JSON.stringify([{ permission: 'question', pattern: '*', action: 'deny' }])

function sessionRow({ id = 'ses_a', parent, permission }: { id?: string; parent?: string; permission?: string }): string {
  return `'${id}', ${quoted(parent)}, '${work}', ${quoted(permission)}`
}
const SESSION = 'id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, permission TEXT'
function kiloStore(...rows: Parameters<typeof sessionRow>[0][]): void {
  fixtureStore(paths.kiloDb, ...table('session', SESSION, ...rows.map(sessionRow))).close()
}

describe('a store, by the conversation\'s row in it', () => {
  it.each(['opencode', 'kilo'] as const)('%s: the person\'s, a script\'s, another agent\'s, and one not there yet', async (engine) => {
    const db = engine === 'kilo' ? paths.kiloDb : paths.opencodeDb
    expect(await ask(agent(engine, { session: 'ses_a' }))).toEqual({ ...state(), again: true })
    fixtureStore(db, ...table('session', SESSION, sessionRow({}), sessionRow({ id: 'ses_run', permission: DENIES }), sessionRow({ id: 'ses_child', parent: 'ses_a' }))).close()
    expect(await ask(agent(engine, { session: 'ses_a', folder: undefined, hasTerminal: false }))).toEqual(inStore(db))
    expect(await ask(agent(engine, { session: 'ses_run' }))).toEqual(OUT)
    expect(await ask(agent(engine, { session: 'ses_child' }))).toEqual(OUT)
    expect(await ask(agent(engine, { session: 'ses_none' }))).toEqual({ ...state(), again: true })
  })

  it('one that is no store of the engine\'s is not asked', async () => {
    const other = join(base, 'elsewhere.db')
    fixtureStore(other, ...table('session', SESSION, sessionRow({}))).close()
    expect(await ask(agent('kilo', { session: 'ses_a', store: other }))).toEqual(state())
  })

  it('Hermes\', in the profile that has it', async () => {
    const columns = 'id TEXT PRIMARY KEY, source TEXT, created_source TEXT, model_config TEXT, parent_session_id TEXT, started_at REAL, ended_at REAL, end_reason TEXT, cwd TEXT'
    const row = (id: string, source: string, { by, config, parent, end }: { by?: string; config?: object; parent?: string; end?: string } = {}): string =>
      `'${id}', '${source}', ${quoted(by)}, ${quoted(config && JSON.stringify(config))}, ${quoted(parent)}, 20, 10, ${quoted(end)}, '${work}'`
    const profile = join(paths.hermesRoot, 'profiles', 'letters')
    mkdirSync(profile, { recursive: true, mode: 0o755 })
    fixtureStore(join(paths.hermesRoot, 'state.db'), ...table('sessions', columns, row('other', 'tui'))).close()
    const db = join(profile, 'state.db')
    fixtureStore(db, ...table('sessions', columns, row('a', 'tui', { end: 'compression' }), row('local', 'local', { by: 'tui' }), row('new', 'local', { by: 'unknown' }),
      row('cron', 'cron'), row('delegated', 'cli', { config: { _delegate_from: 'a' } }), row('child', 'cli', { parent: 'local' }), row('next', 'tui', { parent: 'a' }))).close()
    for (const session of ['a', 'local', 'next']) expect(await ask(agent('hermes', { session, folder: undefined, hasTerminal: false }))).toEqual(inStore(db))
    for (const session of ['cron', 'delegated', 'child']) expect(await ask(agent('hermes', { session }))).toEqual(OUT)
    expect(await ask(agent('hermes', { session: 'new' }))).toEqual({ ...state(), again: true })
    expect(await ask(agent('hermes', { session: 'other', store: db }))).toEqual({ ...state(), again: true })
  })

  it('Devin\'s, but a helper\'s of its own', async () => {
    const db = join(paths.devinHome, 'sessions.db')
    fixtureStore(db, ...table('sessions', 'id TEXT PRIMARY KEY, working_directory TEXT, hidden INTEGER', `'a', '${work}', 0`, `'helper', '${work}', 1`)).close()
    expect(await ask(agent('devin', { session: 'a', folder: undefined }))).toEqual(inStore(db))
    expect(await ask(agent('devin', { session: 'a', hasTerminal: false }))).toEqual(state())
    expect(await ask(agent('devin', { session: 'helper' }))).toEqual(OUT)
  })

  it('OpenClaw\'s, by how it was made', async () => {
    const db = join(paths.openclawStateDir, 'agents', 'main', 'agent', 'openclaw-agent.sqlite')
    mkdirSync(dirname(db), { recursive: true, mode: 0o755 })
    const made = ['operator', 'talk', 'spawn', 'cron', 'internal', 'channel', 'run', 'plugin']
    fixtureStore(db,
      ...table('session_nodes', 'session_key TEXT PRIMARY KEY, current_session_id TEXT, created_via TEXT', ...made.map((via) => `'agent:main:${via}', 'w', '${via}'`), "'agent:main:tui', 'w', NULL"),
      ...table('transcript_events', 'session_id TEXT, seq INTEGER, event_json TEXT', `'w', 0, '${JSON.stringify({ type: 'session', cwd: work })}'`)).close()
    const is = async (via: string, hasTerminal = true) => ask(agent('openclaw', { session: `agent:main:${via}`, folder: undefined, hasTerminal }))
    for (const via of ['operator', 'talk']) expect(await is(via, false)).toEqual(inStore(db))
    for (const via of ['spawn', 'cron', 'internal']) expect(await is(via)).toEqual(OUT)
    // Others may write in a channel.
    for (const via of ['channel', 'run', 'plugin']) expect(await is(via)).toEqual(state())
    expect(await is('tui')).toEqual(inStore(db))
    expect(await is('tui', false)).toEqual(state())
    expect(await ask(agent('openclaw', { session: 'made-up' }))).toEqual({ ...state(), again: true })
  })
})

describe('where a script\'s run can\'t be told from a person\'s, a terminal does', () => {
  const both = async (one: Partial<OutsideAgent> & { engine: string }, is: Verdict): Promise<void> => {
    expect(await ask(agent(one.engine, one))).toEqual(is)
    expect(await ask(agent(one.engine, { ...one, hasTerminal: false }))).toEqual(state())
    expect(logged).toEqual(['[device] outside conversations not read: 1 maybe a script\'s'])
  }

  it('Cursor', async () => {
    const path = put(join(paths.cursorDataDir, 'projects', 'letters', 'agent-transcripts', ID, `${ID}.jsonl`), { role: 'user', message: {} })
    // Its app's own chat, or one whose record is not there yet.
    expect(await ask(agent('cursor', { path }))).toEqual({ ...state(), again: true })
    const meta = (over: object = {}) => put(join(paths.cursorConfigDir, 'chats', cursorBucket(work), ID, 'meta.json'), { createdAtMs: 1, hasConversation: true, cwd: work, ...over })
    meta()
    await both({ engine: 'cursor', path }, words(path))
    meta({ isSubagent: true })
    expect(await ask(agent('cursor', { path }))).toEqual(OUT)
    const child = put(join(dirname(path), 'subagents', `${OTHER}.jsonl`), { role: 'user', message: {} })
    expect(await ask(agent('cursor', { path: child, session: OTHER }))).toEqual(OUT)
  })

  it('Pi', async () => {
    const path = put(join(paths.piAgentDir, 'sessions', '--letters--', `1_${ID}.jsonl`), '', { type: 'session', id: ID, cwd: work })
    await both({ engine: 'pi', path }, words(path))
  })

  it('Pi, in the folder its person moved its conversations to', async () => {
    const moved = join(base, 'pi-moved')
    paths.piSessionDir = moved
    const path = put(join(moved, `1_${ID}.jsonl`), { type: 'session', id: ID, cwd: work })
    await both({ engine: 'pi', path }, words(path))
  })

  it('Muse', async () => {
    const path = put(join(paths.museHome, 'sessions', '2026', '12', '30', ID, 'session.jsonl'),
      { stream: { kind: 'session', id: ID }, payload: { kind: 'metadata', record: { workspace_root: work } } })
    await both({ engine: 'muse', path }, words(path))
  })

  it('Hermes', async () => {
    const db = join(paths.hermesRoot, 'state.db')
    fixtureStore(db, ...table('sessions', 'id TEXT PRIMARY KEY, source TEXT, cwd TEXT', `'a', 'cli', '${work}'`)).close()
    await both({ engine: 'hermes', session: 'a' }, inStore(db))
  })

  it('OpenCode 2, but one that its first version\'s row says is a script\'s', async () => {
    fixtureStore(paths.opencodeDb, ...table('session_v2', SESSION, sessionRow({}), sessionRow({ id: 'ses_run' })),
      ...table('session', SESSION, sessionRow({ id: 'ses_run', permission: DENIES }))).close()
    await both({ engine: 'opencode', session: 'ses_a' }, inStore(paths.opencodeDb))
    expect(await ask(agent('opencode', { session: 'ses_run' }))).toEqual(OUT)
  })
})

describe('an engine of ours', () => {
  it.each(['made-up', 'terminal', 'constructor'])('not %s', async (engine) => {
    expect(await ask(agent(engine, { path: claudeFile() }))).toEqual(OUT)
  })

  it('each is told of where nothing of it can be read, by its state alone', async () => {
    for (const engine of ENGINES) if (engine !== 'terminal') expect((await ask(agent(engine))).told, engine).toEqual({ folder: work })
  })

  it.each(['amp', 'omp'])('%s keeps no conversation that can be read here', async (engine) => {
    expect(await ask(agent(engine, { path: claudeFile() }))).toEqual(state())
  })
})
