import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { LiveEvent } from '../normalize.js'
import type { ProcessRow } from '../processTable.js'
import { OpenSessions } from './external.js'
import { claudeProvider } from './externals/claude.js'
import { listProcesses, processView } from './externals/support.js'
import { SessionSearchIndex, folderWords, type SearchSource, type SessionSearchIndexOptions } from './indexer.js'
import { SessionSearchStore } from './store.js'
import { builtinSqlite } from '../sqliteBuiltin.js'

const dirs: string[] = []
const cleanups: Array<() => void> = []
beforeEach(() => {
  // The engine lookup reads PATH: never the worker's, whose folders decide what engineBin.ts covers (#4983).
  vi.stubEnv('PATH', '')
})
afterEach(() => {
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0)) cleanup()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.useRealTimers()
})

const at = (minute: number) => `2026-09-20T10:${String(minute).padStart(2, '0')}:00.000Z`
const prompt = (text: string, minute: number) => JSON.stringify({ type: 'user', timestamp: at(minute), message: { role: 'user', content: text } }) + '\n'
const answer = (text: string, minute: number) => JSON.stringify({ type: 'assistant', timestamp: at(minute), message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } }) + '\n'

it('catalog preserves a previous owned conversation with its own resume folder and title', async () => {
  const store = SessionSearchStore.open(':memory:')!
  const source: SearchSource = {agentId:'same-agent',sessionId:'old-session',engine:'claude',transcriptPath:null,header:'Previous task',changedAt:1}
  const index = new SessionSearchIndex({store,sources:()=>[source],catalogMetadata:()=>new Map([
    ['old-session',{title:'Earlier conversation',cwd:'/work/earlier',origin:'harness'}],
  ])})
  cleanups.push(()=>{index.stop();store.close()})
  await index.pass(source)
  expect(index.search('',{catalogAfter:''}).hits[0]).toMatchObject({agentId:'same-agent',sessionId:'old-session',catalogEntry:{title:'Earlier conversation',cwd:'/work/earlier'}})
  expect(index.search('Previous').hits[0].external).toBeUndefined()
})

function setup(initial: string, agents?: () => string[], log?: (line: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'session-search-'))
  dirs.push(dir)
  const path = join(dir, 's1.jsonl')
  writeFileSync(path, initial)
  const store = SessionSearchStore.open(':memory:')!
  let sources: SearchSource[] = [{ agentId: 'agent-1', sessionId: 's1', engine: 'claude', transcriptPath: path, header: 'Dial firmware · harness', changedAt: 1 }]
  const index = new SessionSearchIndex({ store, sources: () => sources, agents, touchDelayMs: 5, log })
  cleanups.push(() => { index.stop(); store.close() })
  const found = (query: string) => index.search(query).hits.map((hit) => hit.sessionId)
  const settle = async () => {
    index.sweep()
    await vi.waitFor(() => { expect((index as unknown as { running: boolean }).running).toBe(false) })
    await index.drain()
  }
  return { path, store, index, found, settle, setSources: (next: SearchSource[]) => { sources = next } }
}

describe('SessionSearchIndex', () => {
  it('a later search discovers a new session without waiting for the idle sweep', async () => {
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    cleanups.push(() => clock.mockRestore())
    const store = SessionSearchStore.open(':memory:')!
    let sources: SearchSource[] = []
    let discovered: SearchSource[] = []
    const discover = vi.fn(async () => { discovered = sources })
    const index = new SessionSearchIndex({ store, sources: () => discovered, discover })
    cleanups.push(() => { index.stop(); store.close() })
    index.start(60_000)
    expect(index.search('').ready).toBe(false)
    await vi.waitFor(() => expect(index.search('').ready).toBe(true))
    expect(discover).toHaveBeenCalledTimes(1)

    const dir = mkdtempSync(join(tmpdir(), 'session-search-new-'))
    dirs.push(dir)
    const transcriptPath = join(dir, 'new-terminal.jsonl')
    writeFileSync(transcriptPath, prompt('a new terminal conversation', 0) + answer('Ready.', 1))
    sources = [{ agentId: '', sessionId: 'new-terminal', engine: 'claude',
      transcriptPath, header: '', changedAt: now,
      external: { cwd: '/repo', origin: 'terminal', title: 'New terminal conversation' },
    }]
    now += 5_001
    expect(index.search('', { from: 0, to: now })).toMatchObject({ hits: [], ready: false })
    index.search('')
    await vi.waitFor(() => {
      const result = index.search('', { from: 0, to: now })
      expect(result.ready).toBe(true)
      expect(result.hits.map((hit) => hit.sessionId)).toEqual(['new-terminal'])
    })
    expect(discover).toHaveBeenCalledTimes(2)
  })

  it('discovers on first search and distinguishes an unfinished scan from empty history', async () => {
    const store = SessionSearchStore.open(':memory:')!
    let finish!: () => void
    const discover = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const index = new SessionSearchIndex({ store, sources: () => [], discover })
    cleanups.push(() => { index.stop(); store.close() })
    index.start(60_000)
    expect(index.search('')).toMatchObject({ hits: [], ready: false, pending: 0 })
    await Promise.resolve()
    expect(discover).toHaveBeenCalledTimes(1)
    index.search('')
    index.sweep()
    expect(discover).toHaveBeenCalledTimes(1)
    finish()
    await vi.waitFor(() => expect(index.search('')).toMatchObject({ hits: [], ready: true }))
  })

  it('keeps readiness false through the final indexing pass, then returns discovered history', async () => {
    const store = SessionSearchStore.open(':memory:')!
    let finish!: (events: LiveEvent[]) => void
    const index = new SessionSearchIndex({ store, sources: () => [{
      agentId: '', sessionId: 'existing-codex', engine: 'codex', transcriptPath: null,
      header: '', changedAt: Date.now(), external: { cwd: '/repo', origin: 'terminal', title: 'Existing work' },
      readHistory: () => new Promise<LiveEvent[]>((resolve) => { finish = resolve }),
    }] })
    cleanups.push(() => { index.stop(); store.close() })
    expect(index.search('')).toMatchObject({ ready: false, pending: 0 })
    finish([{ type: 'user_message', payload: { content: 'fix welcome' } }])
    await vi.waitFor(() => {
      const result = index.search('', { from: 0, to: Date.now() + 1 })
      expect(result.ready).toBe(true)
      expect(result.hits[0]).toMatchObject({ sessionId: 'existing-codex', external: { title: 'Existing work' } })
    })
  })

  it('reports discovery failure and lets a later search retry without overlapping scans', async () => {
    const store = SessionSearchStore.open(':memory:')!
    const discover = vi.fn().mockRejectedValueOnce(new Error('not ready')).mockResolvedValue(undefined)
    const index = new SessionSearchIndex({ store, sources: () => [], discover })
    cleanups.push(() => { index.stop(); store.close() })
    index.search('')
    await vi.waitFor(() => expect(index.search('')).toMatchObject({ ready: false, discoveryError: true }))
    expect(discover).toHaveBeenCalledTimes(1)
    index.sweep()
    await vi.waitFor(() => expect(index.search('').ready).toBe(true))
    expect(discover).toHaveBeenCalledTimes(2)
  })

  it('does not resurrect deleted conversation history from an in-flight pass or stale source list', async () => {
    const { index, found, settle, store } = setup(prompt('purge search history', 0) + answer('sensitive fixture', 1))
    await settle()
    expect(found('sensitive')).toEqual(['s1'])
    const pass = index.pass({ agentId: 'agent-1', sessionId: 's1', engine: 'claude', transcriptPath: store.session('s1')!.path, header: 'stale row', changedAt: 2 })
    index.deleteHistory('s1')
    await pass
    await settle()
    expect(found('sensitive')).toEqual([])
    expect(store.session('s1')).toBeUndefined()
  })
  it('indexes a transcript on the first sweep and picks up only what was added since', async () => {
    const { path, store, found, settle } = setup(prompt('why does the dial scroll jump', 0) + answer('The delta is doubled.', 1))
    await settle()
    expect(found('doubled')).toEqual(['s1'])
    const first = store.session('s1')!
    expect(first).toMatchObject({ resumeOffset: 0, resumeTurn: 0, turns: 1, lastAt: Date.parse(at(1)) })

    // The open turn grows, then a new one starts: the pass resumes at the open turn, not the start.
    appendFileSync(path, answer('Halved it in ui.c.', 2) + prompt('now flash the keyboard firmware', 3))
    await settle()
    expect(found('halved')).toEqual(['s1'])
    expect(found('keyboard')).toEqual(['s1'])
    const second = store.session('s1')!
    expect(second.resumeTurn).toBe(1)
    expect(second.resumeOffset).toBeGreaterThan(0)
    expect(store.counts()).toEqual({ sessions: 1, turns: 2 })
    // Nothing indexed twice.
    expect(found('doubled')).toEqual(['s1'])
    expect(store.search('delta')[0].snippet).toContain('doubled')
  })

  it('writes a long first pass in batches, and a pass stopped between them resumes at the next', async () => {
    let transcript = ''
    for (let i = 0; i < 70; i++) transcript += prompt(`step ${i} of the dial rewrite`, i % 60) + answer(`finished step${i}`, i % 60)
    const { store, index, found } = setup(transcript)
    const write = vi.spyOn(store, 'writeSession')
    write.mockImplementationOnce(function (this: SessionSearchStore, ...args) {
      index.stop()
      return SessionSearchStore.prototype.writeSession.apply(this, args)
    })
    index.sweep()
    await vi.waitFor(() => { expect((index as unknown as { running: boolean }).running).toBe(false) })
    // Stopped after the first batch: its rows are in, and the session resumes at the next one.
    expect(store.counts().turns).toBe(32)
    expect(store.session('s1')).toMatchObject({ resumeTurn: 32, mtime: 0 })
    expect(store.session('s1')!.size).toBe(store.session('s1')!.resumeOffset)
    write.mockRestore()

    const resumed = new SessionSearchIndex({ store, sources: () => [{ agentId: 'agent-1', sessionId: 's1', engine: 'claude', transcriptPath: store.session('s1')!.path, header: 'Dial firmware · harness', changedAt: 1 }] })
    cleanups.push(() => resumed.stop())
    resumed.sweep()
    await vi.waitFor(() => { expect((resumed as unknown as { running: boolean }).running).toBe(false) })
    expect(store.counts()).toEqual({ sessions: 1, turns: 70 })
    for (const i of [0, 31, 32, 33, 64, 69]) expect(found(`step${i}`)).toEqual(['s1'])
    expect(store.session('s1')).toMatchObject({ resumeTurn: 69, turns: 70 })
    expect(store.session('s1')!.mtime).toBeGreaterThan(0)
  })

  it('brings a session being written up to date before it answers for a preview', async () => {
    const { path, index, settle } = setup(prompt('why does the dial scroll jump', 0) + answer('Looking at ui.c.', 1))
    await settle()
    // The turn goes on with no turn event yet: the index has not seen this.
    appendFileSync(path, answer('Found it:\n\n- the delta is applied twice', 2))
    const tail = await index.tail('s1')
    expect(tail!.rows.at(-1)).toMatchObject({ ask: 'why does the dial scroll jump', answer: 'Looking at ui.c.\nFound it:\n\n- the delta is applied twice' })
    // Older pages are read as they are: no pass for them.
    expect((await index.tail('s1', { beforeTurn: 0 }))!.rows).toEqual([])
    expect(await index.tail('unknown')).toBeNull()
  })

  it('answers with both of two messages alike in one turn, also when a pass stopped between them', async () => {
    const queued = (text: string, minute: number) => JSON.stringify({
      type: 'attachment', timestamp: at(minute),
      attachment: { type: 'queued_command', prompt: text, commandMode: 'prompt', origin: { kind: 'human' } },
    }) + '\n'
    const upToFirst = prompt('fix the dial scroll', 0) + answer('Reading ui.c.', 1) + queued('go on', 2)
    const fromSecond = queued('go on', 3) + answer('Fixed it.', 4)
    const whole = (await setup(upToFirst + fromSecond).index.tail('s1'))!.rows
    expect(whole).toEqual([
      { turn: 0, at: Date.parse(at(0)), ask: 'fix the dial scroll', answer: 'Reading ui.c.', tools: '' },
      { turn: 1, at: Date.parse(at(2)), ask: 'go on', answer: '', tools: '' },
      { turn: 2, at: Date.parse(at(3)), ask: 'go on', answer: 'Fixed it.', tools: '' },
    ])

    const { path, index, store, settle } = setup(upToFirst)
    await settle()
    expect(store.session('s1')).toMatchObject({ turns: 2, resumeTurn: 1 })
    appendFileSync(path, fromSecond)
    expect((await index.tail('s1'))!.rows).toEqual(whole)
  })

  it("dates a conversation Harness did not start by its engine's time when its lines carry none, and indexes a database's under its title", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'session-search-external-times-'))
    dirs.push(dir)
    // Cursor's lines have no time.
    const cursorFile = join(dir, 'c1.jsonl')
    writeFileSync(cursorFile, JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: '<user_query>ship the dial</user_query>' }] } }) + '\n'
      + JSON.stringify({ role: 'assistant', message: { content: [{ type: 'text', text: 'Shipped.' }] } }) + '\n')
    const events: LiveEvent[] = [
      { type: 'user_message', payload: { content: 'compare cohorts in the warehouse' } },
      { type: 'text_delta', payload: { content: 'Day-7 is 35%.' } },
    ]
    const store = SessionSearchStore.open(':memory:')!
    const sources: SearchSource[] = [
      { agentId: '', sessionId: 'c1', engine: 'cursor', transcriptPath: cursorFile, header: '', changedAt: 1_790_000_000_000, external: { cwd: '/work/dial', origin: 'terminal', title: 'Dial release' } },
      { agentId: '', sessionId: 'ses_1', engine: 'opencode', transcriptPath: null, header: '', changedAt: 1_790_000_100_000, readHistory: async () => events, external: { cwd: '/work/cohorts', origin: 'terminal', title: '' } },
    ]
    const index = new SessionSearchIndex({ store, sources: () => sources, agents: () => [] })
    cleanups.push(() => { index.stop(); store.close() })
    index.sweep()
    await vi.waitFor(() => { expect((index as unknown as { running: boolean }).running).toBe(false) })
    expect(store.session('c1')).toMatchObject({ lastAt: 1_790_000_000_000, title: 'Dial release', cwd: '/work/dial' })
    // A database's conversation, titled by its first ask, with its folder and origin.
    expect(store.session('ses_1')).toMatchObject({ title: 'compare cohorts in the warehouse', cwd: '/work/cohorts', origin: 'terminal', lastAt: 1_790_000_100_000 })
    expect(index.search('warehouse').hits[0]).toMatchObject({ sessionId: 'ses_1', external: { title: 'compare cohorts in the warehouse' } })
    // Read again unchanged: its heading is kept.
    index.sweep()
    await vi.waitFor(() => { expect((index as unknown as { running: boolean }).running).toBe(false) })
    expect(store.session('ses_1')?.title).toBe('compare cohorts in the warehouse')
  })

  it("indexes a conversation Harness did not start under its own title, says if it is open, and drops it with its file", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'session-search-external-'))
    dirs.push(dir)
    const titled = (type: string, key: string, title: string) => JSON.stringify({ type, [key]: title, sessionId: 'e1' }) + '\n'
    const claudeFile = join(dir, 'e1.jsonl')
    writeFileSync(claudeFile, prompt('why does the dial scroll jump', 0) + titled('ai-title', 'aiTitle', 'Dial scroll jump')
      + answer('The delta is doubled.', 1) + titled('custom-title', 'customTitle', 'Dial fix') + titled('ai-title', 'aiTitle', 'Later AI title'))
    const untitledFile = join(dir, 'e2.jsonl')
    writeFileSync(untitledFile, prompt('compare retention\nby cohort please', 0) + answer('Day-7 is 35%.', 1))
    const store = SessionSearchStore.open(':memory:')!
    const open = new Map([['e1', 'terminal' as const]])
    let working: boolean | null = true
    let sources: SearchSource[] = [
      { agentId: '', sessionId: 'e1', engine: 'claude', transcriptPath: claudeFile, header: '', changedAt: 2, external: { cwd: '/work/dial', origin: 'terminal', title: '' } },
      { agentId: '', sessionId: 'e2', engine: 'claude', transcriptPath: untitledFile, header: '', changedAt: 1, external: { cwd: '/work/cohorts', origin: 'claude-app', title: '' } },
    ]
    const index = new SessionSearchIndex({
      store, sources: () => sources, agents: () => [],
      openSessions: { known: () => open, fresh: async () => open, working: async () => working },
    })
    cleanups.push(() => { index.stop(); store.close() })
    const settle = async () => {
      index.sweep()
      await vi.waitFor(() => { expect((index as unknown as { running: boolean }).running).toBe(false) })
    }
    await settle()
    // The person's own title wins over Claude's; with none, the first ask, on one line.
    expect(store.session('e1')).toMatchObject({ agentId: '', title: 'Dial fix', cwd: '/work/dial', origin: 'terminal' })
    expect(store.session('e2')?.title).toBe('compare retention by cohort please')
    // Found by its title, marked as not Harness's, and as open elsewhere.
    const hit = index.search('dial fix').hits[0]
    expect(hit).toMatchObject({ sessionId: 'e1', agentId: '', external: { title: 'Dial fix', cwd: '/work/dial', origin: 'terminal', open: true, openIn: 'terminal' } })
    expect(index.search('cohort').hits[0]).toMatchObject({ sessionId: 'e2', external: { origin: 'claude-app', open: false } })
    const tail = await index.tail('e1')
    expect(tail?.external).toEqual({ title: 'Dial fix', cwd: '/work/dial', origin: 'terminal', open: true, openIn: 'terminal', working: true })
    working = false
    expect((await index.tail('e1'))?.external?.working).toBe(false)
    working = null
    expect((await index.tail('e1'))?.external).not.toHaveProperty('working')

    // Its file gone, it leaves the index at the next sweep.
    sources = sources.filter((source) => source.sessionId !== 'e2')
    await settle()
    expect(store.session('e2')).toBeUndefined()
    expect(store.session('e1')).toBeDefined()
  })

  // Cmd-P must not resume a conversation the Claude app still has open: two processes would write it. Desktop refuses
  // a hit that is open in an app (swarm_search.dart `sessionUnavailable`), so the daemon has to say so. It did not:
  // macOS `ps` cut the app's Claude Code to `/Users/<name>` and nothing matched it as Claude Code (2026-11-15).
  it('says a conversation the Claude app has open is open in an app', async () => {
    const root = mkdtempSync(join(tmpdir(), 'session-search-claude-app-'))
    dirs.push(root)
    const sessionId = '33333333-3333-4333-8333-333333333333'
    const path = '/Users/someone/Library/Application Support/Claude/claude-code/2.1.325/485fdac4332e/claude.app/Contents/MacOS/claude'
    const startMarker = 'Sun Nov 15 15:41:22 2026'
    // The row as macOS reads it: `comm` cut at 16 bytes, argv[0] split at the space, the whole path beside them.
    const app: ProcessRow = { pid: 73704, parentPid: 73703, executable: path.slice(0, 16), startMarker,
      args: `${path} --output-format stream-json`, commandPath: path }
    // Claude Code's own record of the session it has open (engines/claude/adoption.ts).
    mkdirSync(join(root, 'sessions'))
    writeFileSync(join(root, 'sessions', '73704.json'), JSON.stringify({ pid: 73704, sessionId, status: 'idle', startedAt: Date.parse(startMarker) + 400 }))
    const transcriptPath = join(root, `${sessionId}.jsonl`)
    writeFileSync(transcriptPath, prompt('why does the dial scroll jump', 0) + answer('The delta is doubled.', 1))
    const openSessions = new OpenSessions({
      providers: [claudeProvider({ projectsDir: join(root, 'projects'), home: root })],
      view: () => processView(async () => null, () => true, () => listProcesses(async () => [app])),
      // The app's process has no terminal, and is in no pane of Harness's.
      ttys: async (pids) => new Map(pids.map((pid) => [pid, null])),
      harnessTtys: async () => new Set(),
    })
    const store = SessionSearchStore.open(':memory:')!
    const index = new SessionSearchIndex({
      store, agents: () => [], openSessions,
      sources: () => [{ agentId: '', sessionId, engine: 'claude', transcriptPath, header: '', changedAt: 1,
        external: { cwd: '/work/dial', origin: 'claude-app', title: '' } }],
    })
    cleanups.push(() => { index.stop(); store.close() })
    index.sweep()
    await vi.waitFor(() => { expect((index as unknown as { running: boolean }).running).toBe(false) })
    // A search never waits for a process table: it reads the last look.
    await openSessions.fresh()
    expect(index.search('dial scroll').hits[0]).toMatchObject({ sessionId, agentId: '', external: { origin: 'claude-app', open: true, openIn: 'app' } })
  })

  it('starts over when the transcript was rewritten shorter', async () => {
    const { path, found, settle } = setup(prompt('first long conversation about cohorts and retention', 0) + answer('Done with the cohort table.', 1))
    await settle()
    writeFileSync(path, prompt('tiny', 0))
    await settle()
    expect(found('cohort')).toEqual([])
    expect(found('tiny')).toEqual(['s1'])
  })

  it('updates the name without rereading the transcript, and forgets sessions of deleted agents', async () => {
    const { store, found, settle, setSources, path } = setup(prompt('flash it', 0))
    await settle()
    setSources([{ agentId: 'agent-1', sessionId: 's1', engine: 'claude', transcriptPath: path, header: 'Keyboard firmware', changedAt: 2 }])
    await settle()
    expect(found('keyboard')).toEqual(['s1'])
    expect(found('dial')).toEqual([])
    expect(store.session('s1')!.turns).toBe(1)

    // An agent's earlier session (before a /clear) stays while the agent does…
    setSources([{ agentId: 'agent-1', sessionId: 's2', engine: 'terminal', transcriptPath: null, header: 'Keyboard firmware', changedAt: 3 }])
    await settle()
    expect(found('flash')).toEqual(['s1'])
    // …and goes with it.
    setSources([])
    await settle()
    expect(found('flash')).toEqual([])
    expect(store.counts().sessions).toBe(0)
  })

  it("keeps a Harness session's folder and title on its row, filled in and kept current without reading its transcript again", async () => {
    // A row indexed before Harness rows carried either: on one Mac, all 165 of them.
    const { store, index, settle, setSources, path } = setup(prompt('flash the dial firmware', 0) + answer('Flashed.', 1))
    await settle()
    expect(store.session('s1')).toMatchObject({ agentId: 'agent-1', title: '', cwd: '', origin: '' })
    const write = vi.spyOn(store, 'writeSession')
    const harness = (cwd: string, title: string): SearchSource =>
      ({ agentId: 'agent-1', sessionId: 's1', engine: 'claude', transcriptPath: path, header: 'Dial firmware · harness', changedAt: 1, harness: { cwd, title } })

    // The next sweep fills it in: the header row alone, no turn read again.
    setSources([harness('/work/dial/firmware', 'Dial firmware')])
    await settle()
    expect(store.session('s1')).toMatchObject({ agentId: 'agent-1', header: 'Dial firmware · harness', title: 'Dial firmware', cwd: '/work/dial/firmware', origin: '', turns: 1 })
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0][2]).toEqual([])
    await settle()
    expect(write).toHaveBeenCalledTimes(1)

    // A rename, and a folder put right, under the same header: each reaches the row.
    setSources([harness('/work/dial/firmware', 'Keyboard firmware')])
    await settle()
    expect(store.session('s1')?.title).toBe('Keyboard firmware')
    setSources([harness('/Users/me/work/dial/firmware', 'Keyboard firmware')])
    await settle()
    expect(store.session('s1')?.cwd).toBe('/Users/me/work/dial/firmware')
    expect(write.mock.calls.map((call) => call[2])).toEqual([[], [], []])

    // Still Harness's: no hit or preview of it reads as a conversation Harness did not start.
    expect(index.search('flash').hits[0]).toMatchObject({ sessionId: 's1', agentId: 'agent-1' })
    expect(index.search('flash').hits[0].external).toBeUndefined()
    expect((await index.tail('s1'))?.external).toBeUndefined()
    // A catalog entry the harness records do not cover any more (an earlier conversation) now has
    // its own title and folder, as the records give a current one, where it had the header and no folder.
    expect(index.search('', { catalogAfter: '' }).hits[0].catalogEntry).toEqual({ title: 'Keyboard firmware', cwd: '/Users/me/work/dial/firmware', origin: 'harness' })

    // A transcript read from the start writes them with its turns.
    write.mockClear()
    writeFileSync(path, prompt('tiny', 0))
    await settle()
    expect(store.session('s1')).toMatchObject({ title: 'Keyboard firmware', cwd: '/Users/me/work/dial/firmware', turns: 1 })
    expect(write.mock.calls[0][2]).toHaveLength(1)
  })

  it("keeps the folder and title of a Harness session with nothing to read, or a database's history, without reading it again", async () => {
    const store = SessionSearchStore.open(':memory:')!
    let reads = 0
    const history: LiveEvent[] = [{ type: 'user_message', payload: { content: 'draft the release notes' } }]
    let sources: SearchSource[] = []
    const set = (cwd: string, title: string) => {
      sources = [
        { agentId: 'agent-t', sessionId: 'term', engine: 'terminal', transcriptPath: null, header: 'Shell', changedAt: 1, harness: { cwd, title } },
        { agentId: 'agent-oc', sessionId: 'ses_1', engine: 'opencode', transcriptPath: null, header: 'OpenCode harness', changedAt: 100,
          readHistory: async () => { reads++; return history }, harness: { cwd, title } },
      ]
    }
    const index = new SessionSearchIndex({ store, sources: () => sources })
    cleanups.push(() => { index.stop(); store.close() })
    const settle = async () => {
      index.sweep()
      await vi.waitFor(() => { expect((index as unknown as { running: boolean }).running).toBe(false) })
    }
    set('/work/notes', 'Release notes')
    await settle()
    for (const id of ['term', 'ses_1']) expect(store.session(id)).toMatchObject({ title: 'Release notes', cwd: '/work/notes', origin: '' })
    expect(reads).toBe(1)
    const write = vi.spyOn(store, 'writeSession')
    await settle()
    expect(write).not.toHaveBeenCalled()

    set('/work/notes', 'Changelog')
    await settle()
    set('/work/release-notes', 'Changelog')
    await settle()
    for (const id of ['term', 'ses_1']) expect(store.session(id)).toMatchObject({ agentId: id === 'term' ? 'agent-t' : 'agent-oc', title: 'Changelog', cwd: '/work/release-notes', origin: '' })
    expect(write).toHaveBeenCalledTimes(4)
    expect(store.session('ses_1')?.turns).toBe(1)
    expect(reads).toBe(1)

    // Read again after a turn event, with nothing new said: a changed folder alone is still written.
    set('/work/notes', 'Changelog')
    index.touch('ses_1')
    await settle()
    expect(reads).toBe(2)
    expect(store.session('ses_1')).toMatchObject({ cwd: '/work/notes', turns: 1, lastAt: 100 })
  })

  it('indexes a touched session shortly after its turn event', async () => {
    const { path, index, found } = setup(prompt('first ask', 0))
    index.touch('s1')
    await vi.waitFor(() => { expect(found('first')).toEqual(['s1']) })
    appendFileSync(path, prompt('second ask about tmux', 1))
    index.touch('s1')
    index.touch('s1')
    await vi.waitFor(() => { expect(found('tmux')).toEqual(['s1']) })
  })

  it('reads a database-backed history whole, again only when the session changed', async () => {
    const store = SessionSearchStore.open(':memory:')!
    let reads = 0
    let history: LiveEvent[] = [
      { type: 'user_message', payload: { content: 'draft the release notes' } },
      { type: 'text_delta', payload: { content: 'Drafted them in RELEASE.md.' } },
    ]
    let source: SearchSource = {
      agentId: 'agent-oc', sessionId: 'ses_1', engine: 'opencode', transcriptPath: null, header: 'OpenCode harness',
      changedAt: 100, readHistory: async () => { reads++; return history },
    }
    const index = new SessionSearchIndex({ store, sources: () => [source], touchDelayMs: 5 })
    cleanups.push(() => { index.stop(); store.close() })
    const found = (query: string) => index.search(query).hits.map((hit) => hit.sessionId)
    index.sweep()
    await vi.waitFor(() => { expect(found('release')).toEqual(['ses_1']) })
    expect(store.session('ses_1')).toMatchObject({ turns: 1, lastAt: 100 })

    index.sweep()
    await index.drain()
    expect(reads).toBe(1)

    // A turn event marks it changed even before its update time moves.
    history = [...history, { type: 'user_message', payload: { content: 'now tag v2' } }]
    index.touch('ses_1')
    await vi.waitFor(() => { expect(found('tag')).toEqual(['ses_1']) })
    expect(reads).toBe(2)

    // A turn event that changed nothing leaves it as it was worked on.
    const before = store.session('ses_1')!.lastAt
    index.touch('ses_1')
    await vi.waitFor(() => { expect(reads).toBe(3) })
    await index.drain()
    expect(store.session('ses_1')!.lastAt).toBe(before)

    const now = Date.now()
    history = [...history, { type: 'user_message', payload: { content: 'publish the changelog' } }]
    index.touch('ses_1')
    await vi.waitFor(() => { expect(found('changelog')).toEqual(['ses_1']) })
    expect(store.session('ses_1')!.turns).toBe(3)
    expect(store.session('ses_1')!.lastAt).toBeGreaterThanOrEqual(now)

    // A turn whose event was lost (the daemon restarted first): its activity stamp moved, so the
    // next sweep reads it, and dates it by that stamp.
    history = [...history, { type: 'user_message', payload: { content: 'archive the old builds' } }]
    source = { ...source, changedAt: 5_000 }
    const restarted = new SessionSearchIndex({ store, sources: () => [source] })
    cleanups.push(() => restarted.stop())
    restarted.sweep()
    await vi.waitFor(() => { expect(restarted.search('archive').hits.map((hit) => hit.sessionId)).toEqual(['ses_1']) })
    expect(store.session('ses_1')).toMatchObject({ turns: 4, lastAt: 5_000 })
    restarted.sweep()
    await restarted.drain()
    expect(reads).toBe(5)
  })

  it('keeps an agent\'s sessions while the agent exists, even with nothing to read right now', async () => {
    let agents = ['agent-1']
    const { store, found, settle, setSources } = setup(prompt('the first conversation about tmux', 0), () => agents)
    await settle()
    setSources([])
    await settle()
    expect(found('tmux')).toEqual(['s1'])
    agents = []
    await settle()
    expect(store.counts().sessions).toBe(0)
  })

  // A folder stands for whatever is not a regular file (engines/kit/transcriptOpen.spec.ts has the rest).
  it('a transcript that is not a regular file is nothing to read: its name is found, what was read of it stays, and no pass fails', async () => {
    const logged = vi.fn()
    const { path, store, found, settle, setSources } = setup(prompt('why does the dial scroll jump', 0) + answer('The delta is doubled.', 1), undefined, logged)
    await settle()
    const read = store.session('s1')!
    logged.mockClear()
    const other = join(path, '..', 'other.jsonl')
    mkdirSync(other)
    rmSync(path)
    mkdirSync(path)
    const row = { agentId: 'agent-1', engine: 'claude', changedAt: 2 }
    setSources([{ ...row, sessionId: 's1', transcriptPath: path, header: 'Cable firmware · harness' },
      { ...row, sessionId: 's2', transcriptPath: other, header: 'Keyboard layout · harness' }])
    await settle()
    expect(logged).not.toHaveBeenCalled()
    expect([found('keyboard'), found('cable'), found('doubled')]).toEqual([['s2'], ['s1'], ['s1']])
    expect(store.session('s1')).toEqual({ ...read, header: 'Cable firmware · harness' })
    expect(store.session('s2')).toMatchObject({ size: 0, resumeOffset: 0, turns: 0 })

    // A regular file again, it is read from where the last pass stopped.
    rmSync(path, { recursive: true })
    writeFileSync(path, prompt('why does the dial scroll jump', 0) + answer('The delta is doubled.', 1) + prompt('now flash it', 2))
    await settle()
    expect([found('doubled'), found('flash')]).toEqual([['s1'], ['s1']])
    expect(logged).not.toHaveBeenCalled()
  })

  it('an empty transcript is read, and its first turn is found', async () => {
    const { path, store, found, settle } = setup('')
    await settle()
    expect(store.session('s1')).toMatchObject({ path, size: 0, turns: 0 })
    expect(found('dial')).toEqual(['s1'])
    appendFileSync(path, prompt('why does the wheel jump', 0))
    await settle()
    expect(found('wheel')).toEqual(['s1'])
  })

  it('names folders the way a person would: the last two segments', () => {
    expect(folderWords('/home/me/code/worktrees/autonomous-harness/dapper-otter')).toBe('dapper-otter autonomous-harness')
    expect(folderWords('C:\\work\\app')).toBe('app work')
    expect(folderWords(null)).toBe('')
  })
})

describe('SessionSearchIndex forgetting', () => {
  // a1 has s1 (current) and s0 (before a /new); a2 has s2; two outside conversations e1, e2 (agent id '').
  const source = (agentId: string, sessionId: string): SearchSource => ({
    agentId, sessionId, engine: 'claude', transcriptPath: null, header: `${sessionId} work`, changedAt: 1,
    ...(agentId ? {} : { external: { cwd: '/work', origin: 'terminal', title: sessionId } }),
  })
  let path: string
  let store: SessionSearchStore
  let index: SessionSearchIndex
  let sources: SearchSource[]
  let discover: () => Promise<void>
  let options: Omit<SessionSearchIndexOptions, 'store'>
  let logs: string[]
  const drained = (target: SessionSearchIndex) => vi.waitFor(() => {
    const state = target as unknown as { discovering: boolean; running: boolean }
    expect(state.discovering || state.running).toBe(false)
  })
  const indexOn = (onStore: SessionSearchStore) => {
    const made = new SessionSearchIndex({ ...options, store: onStore })
    cleanups.push(() => { made.stop(); onStore.close() })
    return made
  }

  beforeEach(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'session-search-forget-'))
    dirs.push(dir)
    path = join(dir, 'index.db')
    sources = [source('a1', 's1'), source('a2', 's2'), source('', 'e1'), source('', 'e2')]
    discover = async () => {}
    logs = []
    options = { sources: () => sources, agents: () => ['a1', 'a2'], discover: () => discover(), log: (line) => logs.push(line) }
    store = SessionSearchStore.open(path)!
    store.writeSession({ sessionId: 's0', agentId: 'a1', engine: 'claude', path: '', header: 's0 work', size: 0, mtime: 0,
      resumeOffset: 0, resumeTurn: 0, lastAt: 1, turns: 0 }, 0, [])
    index = indexOn(store)
    index.sweep(); await drained(index)
    expect(store.sessionIds().sort()).toEqual(['e1', 'e2', 's0', 's1', 's2'])
  })

  it("deleting a harness's conversation removes every session filed under its agent, and no one else's", () => {
    index.deleteHistory('s1')
    expect(store.sessionIds().sort()).toEqual(['e1', 'e2', 's2'])
    index.deleteHistory('e1')
    expect(store.sessionIds().sort()).toEqual(['e2', 's2'])
  })

  it('a deleted conversation still on disk is not indexed again, by this index or by a new one on the same store', async () => {
    // Its source is still listed: OpenClaw's kept store.
    index.deleteHistory('s1')
    index.sweep(); await drained(index)
    expect(store.session('s1')).toBeUndefined()
    const restarted = indexOn(SessionSearchStore.open(path)!)
    restarted.sweep(); await drained(restarted)
    expect(restarted.session('s1')).toBeUndefined()
  })

  it('the exclusion goes once the conversation is gone from disk, never after a discovery that failed', async () => {
    index.deleteHistory('s1')
    sources = sources.filter((listed) => listed.sessionId !== 's1')
    discover = async () => { throw new Error('scan failed') }
    index.sweep(); await drained(index)
    expect(store.excluded().has('s1')).toBe(true)
    discover = async () => {}
    index.sweep(); await drained(index)
    expect(store.excluded().has('s1')).toBe(false)
  })

  // `harness search` reads the file while the daemon runs: a read open across the delete keeps the checkpoint from
  // finishing, and the erased words stay in the files until one does.
  it('a checkpoint a reader held is said, and finished at the next sweep', async () => {
    store.writeSession({ sessionId: 's9', agentId: 'a1', engine: 'claude', path: '', header: 's9 work', size: 0, mtime: 0,
      resumeOffset: 0, resumeTurn: 0, lastAt: 1, turns: 1 }, 0, [{ turn: 0, offset: 0, at: null, ask: 'email zanzibarquokka', answer: 'sent', tools: '' }])
    store.checkpoint()
    const reader = new (builtinSqlite()!)(path, { readOnly: true })
    reader.exec('BEGIN')
    reader.prepare('SELECT count(*) FROM turns').all()
    index.deleteHistory('s1')
    expect(logs).toContain('[search] a reader held the index: what a delete erased stays in its files until it lets go')
    reader.exec('COMMIT')
    reader.close()
    index.sweep(); await drained(index)
    const bytes = Buffer.concat(['', '-wal'].filter((suffix) => existsSync(path + suffix)).map((suffix) => readFileSync(path + suffix)))
    expect(bytes.includes('zanzibarquokka')).toBe(false)
  })

  // A search's read lasts milliseconds: the delete's words leave the files a second after it, not at a sweep minutes on.
  it('a checkpoint a reader held is asked again a second later, a few times at most', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      store.writeSession({ sessionId: 's9', agentId: 'a1', engine: 'claude', path: '', header: 's9 work', size: 0, mtime: 0,
        resumeOffset: 0, resumeTurn: 0, lastAt: 1, turns: 1 }, 0, [{ turn: 0, offset: 0, at: null, ask: 'email zanzibarquokka', answer: 'sent', tools: '' }])
      store.checkpoint()
      const checkpoint = vi.spyOn(store, 'checkpoint')
      const reader = new (builtinSqlite()!)(path, { readOnly: true })
      reader.exec('BEGIN')
      reader.prepare('SELECT count(*) FROM turns').all()
      index.deleteHistory('s1')
      vi.advanceTimersByTime(1_000)
      expect(checkpoint).toHaveBeenCalledTimes(2)
      reader.exec('COMMIT')
      reader.close()
      vi.advanceTimersByTime(2_000)
      expect(checkpoint).toHaveBeenCalledTimes(3)
      const bytes = Buffer.concat(['', '-wal'].filter((suffix) => existsSync(path + suffix)).map((suffix) => readFileSync(path + suffix)))
      expect(bytes.includes('zanzibarquokka')).toBe(false)
      vi.advanceTimersByTime(60_000)
      expect(checkpoint).toHaveBeenCalledTimes(3)
      // One a reader never lets go is asked again a few times, then left to the sweep.
      const held = new (builtinSqlite()!)(path, { readOnly: true })
      held.exec('BEGIN')
      held.prepare('SELECT count(*) FROM turns').all()
      index.deleteHistory('s2')
      vi.advanceTimersByTime(10 * 60_000)
      expect(checkpoint).toHaveBeenCalledTimes(3 + 1 + 5)
      held.exec('COMMIT')
      held.close()
    } finally { vi.useRealTimers() }
  })

  it('a pass still reading a deleted conversation does not write it back, though a sweep meanwhile found it gone', async () => {
    let read: ((events: LiveEvent[]) => void) | undefined
    sources = [...sources, { ...source('a3', 'h1'), readHistory: () => new Promise<LiveEvent[]>((resolve) => { read = resolve }) }]
    index.sweep()
    await vi.waitFor(() => expect(read).toBeDefined())
    index.deleteHistory('h1')
    sources = sources.filter((listed) => listed.sessionId !== 'h1')
    index.sweep()
    await vi.waitFor(() => expect((index as unknown as { discovering: boolean }).discovering).toBe(false))
    read!([{ type: 'user_message', payload: { content: 'the secret plan' } }])
    await drained(index)
    expect(store.session('h1')).toBeUndefined()
    expect(store.excluded().has('h1')).toBe(true)
    index.sweep(); await drained(index)
    expect(store.excluded().has('h1')).toBe(false)
  })
})
