/** Which process has which Muse Code conversation open, from the records Muse keeps of its open sessions. */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OpenSessions, SessionRows } from '../../lib/sessionSearch/external.js'
import type { ProcessView, RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { lastMuseAnswer, MuseCallers, museLog, museRecords, museStands, openMuse, watchMuse } from './museOpen.js'

const ID = '01a2c652-b9c3-7f81-9f70-746379d1199a', OTHER = '01a2c653-0000-7000-8000-000000000001'
const AT = Date.parse('2026-12-30T09:39:46Z')
let home = ''
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'muse-open-')); mkdirSync(museRecords(home), { recursive: true }) })
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

/** A record as Muse 1.5.5 writes one, [at] when it did. */
function open(id: string, pid: number | string, at = AT + 1000): void {
  const file = join(museRecords(home), `${id}.json`)
  writeFileSync(file, JSON.stringify({ schema_version: 1, session_id: id, session_name: null, endpoint_hint: 'ms-1.sock', workspace_label: 'p',
    target_eligibility: 'message_capable', process_generation_hint: typeof pid === 'number' ? `pid=${pid}` : pid }))
  utimesSync(file, at / 1000, at / 1000)
}
function log(id: string, ...events: Record<string, unknown>[]): string {
  const folder = join(home, 'sessions', '2026', '12', '30', id)
  mkdirSync(folder, { recursive: true })
  const row = (payload: object) => JSON.stringify({ stream: { kind: 'session', id }, recorded_at: AT * 1000, payload }) + '\n'
  writeFileSync(join(folder, 'session.jsonl'), row({ kind: 'metadata', record: { workspace_root: '/work/notes' } }) + events.map((event) => row({ kind: 'run', event })).join(''))
  return join(folder, 'session.jsonl')
}
const muse = (pid: number, over: Partial<RunningProcess> = {}): RunningProcess =>
  ({ pid, ppid: 1, executable: 'muse-bin-1.5.5-R11585.1', args: '/x/muse-bin-1.5.5-R11585.1', started: AT, ...over })

function look(rows: RunningProcess[], cwds: Record<number, string> = {}, asked: number[][] = [], callers = new MuseCallers()) {
  const view: ProcessView = {
    list: async () => rows, openFiles: async () => new Map(), openFilesOf: async () => new Map(), alive: () => true,
    cwds: async (pids) => { asked.push([...pids]); return new Map(pids.flatMap((pid) => cwds[pid] ? [[pid, cwds[pid]] as const] : [])) },
  }
  const providers = [openMuse({ home: () => home, callers })]
  const sessions = new OpenSessions({ providers, view: () => view, ttys: async () => new Map(), harnessTtys: async () => new Set(), maxAgeMs: 0 })
  return {
    owners: async () => [...await sessions.owners()].map(([id, { pid }]) => [id, pid]),
    rows: async () => { const owners = await sessions.owners(); return new SessionRows({ providers }).find(new Map([...owners].map(([id]) => [id, 'muse']))) },
    busy: async (id: string) => sessions.busy((await sessions.owners()).get(id)!),
  }
}

it('lists one just opened, before its first prompt, by its process\'s folder', async () => {
  open(ID, 42)
  const muses = look([muse(42)], { 42: '/work/letters' })
  expect(await muses.owners()).toEqual([[ID, 42]])
  expect((await muses.rows()).get(ID)).toMatchObject({ cwd: '/work/letters', transcriptPath: null, engine: 'muse' })
  expect(await muses.busy(ID)).toBe(false)
})

it('reads its folder and its turn from its log once it has one, and asks no process for them', async () => {
  open(ID, 42)
  const path = log(ID, { kind: 'started', prompt: 'x' })
  const asked: number[][] = []
  const muses = look([muse(42)], {}, asked)
  expect((await muses.rows()).get(ID)).toMatchObject({ cwd: '/work/notes', transcriptPath: path })
  expect(await muses.busy(ID)).toBe(true)
  log(ID, { kind: 'started', prompt: 'x' }, { kind: 'terminal' })
  expect(await muses.busy(ID)).toBe(false)
  expect(asked).toEqual([])
  expect(await museLog(home, ID)).toBe(path)
})

it('reads its first turn from the log that came since the look that found it', async () => {
  open(ID, 42)
  const provider = openMuse({ home: () => home, callers: new MuseCallers() })
  const [claim] = await provider.owners!({ list: async () => [muse(42)], alive: () => true, cwds: async () => new Map([[42, '/w']]) } as unknown as ProcessView)
  expect(await provider.busy!({ engine: 'muse', ...claim } as never)).toBe(false)
  log(ID, { kind: 'started', prompt: 'x' })
  expect(await provider.busy!({ engine: 'muse', ...claim } as never)).toBe(true)
})

it('gives the last look\'s rows while the next one runs', async () => {
  open(ID, 42)
  const provider = openMuse({ home: () => home, callers: new MuseCallers() })
  let go = (): void => {}
  const view = (cwds: ProcessView['cwds']) => ({ list: async () => [muse(42)], alive: () => true, cwds }) as unknown as ProcessView
  await provider.owners!(view(async () => new Map([[42, '/w']])))
  const next = provider.owners!(view(() => new Promise((done) => { go = () => done(new Map([[42, '/w']])) })))
  await vi.waitFor(() => { go(); expect(go).not.toBe(undefined) })
  const during = provider.scan!({} as never)
  expect(await during).toHaveLength(1)
  await vi.waitFor(async () => { go(); await Promise.race([next, Promise.reject(new Error('waits'))]) })
})

it('finds a log in the folder of the day before or after, as another time zone names it', async () => {
  const folder = join(home, 'sessions', '2026', '12', '29', ID)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'session.jsonl'), '')
  expect(await museLog(home, ID)).toBe(join(folder, 'session.jsonl'))
})

it('takes no record of a Muse that is gone, whose pid another program or a later Muse has', async () => {
  open(ID, 42)
  expect(await look([]).owners()).toEqual([])
  expect(await look([muse(42, { executable: 'vim', args: 'vim' })]).owners()).toEqual([])
  expect(await look([muse(42, { started: AT + 60_000 })]).owners()).toEqual([])
  expect(await look([muse(42, { started: undefined })]).owners()).toEqual([])
})

it('gives a process its newest conversation alone, as after /clear', async () => {
  open(ID, 42)
  open(OTHER, 42, AT + 5000)
  expect(await look([muse(42)], { 42: '/w' }).owners()).toEqual([[OTHER, 42]])
})

it('leaves out one in a Harness pane, under its terminal host', async () => {
  open(ID, 42)
  const host = { pid: 7, ppid: 1, executable: 'harness-pty.exe', args: 'harness-pty.exe serve' }
  const shell = { pid: 9, ppid: 7, executable: 'pwsh.exe', args: 'pwsh' }
  expect(await look([muse(42, { ppid: 9 }), shell, host], { 42: '/w' }).owners()).toEqual([])
  // Windows gives a freed pid to a later process and keeps the child's parent as it was.
  expect(await look([muse(42, { ppid: 9 }), { ...shell, started: AT - 5000 }, { ...host, started: AT + 1000 }], { 42: '/w' }).owners()).toEqual([[ID, 42]])
})

it.each(['pid=0', 'pid=42x', 'boot=1', 42.5, ''])('reads a hint of another shape as none: %s', async (hint) => {
  open(ID, hint as string)
  expect(await look([muse(42)]).owners()).toEqual([])
})

it('reads at most 200 records, none of a name that is no session\'s or longer than one can be', async () => {
  writeFileSync(join(museRecords(home), '..%2f.json'), '{}')
  writeFileSync(join(museRecords(home), `${ID}.json`), 'x'.repeat(100_000))
  const ids = Array.from({ length: 210 }, (_, at) => `01a2c653-0000-7000-8000-${String(at).padStart(12, '0')}`)
  ids.forEach((id, at) => open(id, 100 + at, AT + 1000 + at * 1000))
  const owners = await look(ids.map((_, at) => muse(100 + at)), Object.fromEntries(ids.map((_, at) => [100 + at, '/w']))).owners()
  expect(owners).toHaveLength(200)
  // The newest are kept.
  expect(owners).toContainEqual([ids[209], 309])
})

// On Windows Muse 1.5.5 keeps no record of its open sessions: its hook's caller says which process has which.
it('lists one its hook told of, where Muse keeps no record, by its log\'s folder', async () => {
  rmSync(museRecords(home), { recursive: true })
  const path = log(ID, { kind: 'started', prompt: 'x' })
  const callers = new MuseCallers()
  callers.tell(ID, 42, AT + 2000)
  const muses = look([muse(42)], {}, [], callers)
  expect(await muses.owners()).toEqual([[ID, 42]])
  expect((await muses.rows()).get(ID)).toMatchObject({ cwd: '/work/notes', transcriptPath: path })
  // The next conversation in that process, after /clear.
  callers.tell(OTHER, 42, AT + 9000)
  expect(await look([muse(42)], { 42: '/w' }, [], callers).owners()).toEqual([[OTHER, 42]])
  expect(callers.of(ID)).toBeNull()
  // Its pid another program's, or a later Muse's.
  expect(await look([muse(42, { executable: 'cmd.exe', args: 'cmd.exe' })], {}, [], callers).owners()).toEqual([])
  expect(await look([muse(42, { started: AT + 60_000 })], {}, [], callers).owners()).toEqual([])
})

it('keeps the newest 200 of what hooks told', () => {
  const callers = new MuseCallers()
  for (let at = 0; at < 210; at++) callers.tell(`s${at}`, 100 + at, AT + at)
  expect([callers.of('s9'), callers.of('s10'), callers.of('s209')]).toEqual([null, { pid: 110, at: AT + 10 }, { pid: 309, at: AT + 209 }])
})

it.each(['exec --provider echo hello there', '--provider echo exec hello', '-c a=1 exec x', 'serve', '--model=m acp'])('leaves out a run with no screen, which keeps a record too: muse %s', async (args) => {
  open(ID, 42)
  expect(await look([muse(42, { args: `/x/muse-bin-1.5.5-R11585.1 ${args}` })], { 42: '/w' }).owners()).toEqual([])
})

it.each(['--provider echo', 'resume --last', 'please exec this', '--model exec-1'])('lists one at its screen, whatever its words: muse %s', async (args) => {
  open(ID, 42)
  expect(await look([muse(42, { args: `/x/muse-bin-1.5.5-R11585.1 ${args}` })], { 42: '/w' }).owners()).toEqual([[ID, 42]])
})

describe('whether a conversation stands at its prompt, by its log', () => {
  const add = (path: string, kind: string, event?: object, id = ID): void =>
    appendFileSync(path, `${JSON.stringify({ stream: { kind: 'session', id }, payload: event ? { kind, event } : { kind } })}\n`)
  /** A file's last write as Windows says it: in 100 ns since 1601. */
  const written = (path: string): string => `w:${statSync(path, { bigint: true }).mtimeNs / 100n + 116_444_736_000_000_000n}`
  const over = [{ kind: 'started', prompt: 'x' }, { kind: 'terminal', terminal: 'completed' }]

  it('once its last turn ended, however it did, and gives the log and its length', async () => {
    const path = log(ID, ...over)
    expect(await museStands(home, ID)).toEqual({ log: path, length: statSync(path).size, written: written(path), still: expect.any(Number) })
    log(ID, { kind: 'started', prompt: 'ệ' }, { kind: 'terminal', terminal: 'cancelled', reason: 'cancelled during model step' })
    expect(await museStands(home, ID)).toEqual({ log: path, length: statSync(path).size, written: written(path), still: expect.any(Number) })
    utimesSync(path, new Date(), new Date(Date.now() - 5000))
    expect(Math.round((await museStands(home, ID) as { still: number }).still / 1000)).toBe(5)
    // What an idle Muse writes after a turn: in a git folder its branch, a `/` command, and a shell line of the person's with
    // all that ran for it.
    for (const kind of ['workspace_branch', 'command_invoked', 'goal_handoff_safety', 'user_shell_command']) add(path, kind)
    add(path, 'run', { kind: 'task_stream_linked' })
    for (const kind of ['task', 'user_shell_result']) add(path, kind)
    expect(await museStands(home, ID)).toEqual({ log: path, length: statSync(path).size, written: written(path), still: expect.any(Number) })
  })

  it.each<[string, (path: string) => void]>([
    ['a turn runs', (path) => { add(path, 'run', { kind: 'started', prompt: 'y' }) }],
    ['a turn runs, and its last word is another\'s', (path) => { add(path, 'run', { kind: 'started', prompt: 'y' }); add(path, 'run', { kind: 'terminal' }, OTHER) }],
    ['it asks to run a command', (path) => { add(path, 'run', { kind: 'started', prompt: 'y' }); add(path, 'approval', { kind: 'requested' }) }],
    ['a question is open', (path) => { add(path, 'run', { kind: 'assistant_tool_calls_committed', tool_calls: [{ name: 'request_user_input' }] }) }],
    ['it takes a prompt, whose turn has not started', (path) => { add(path, 'command_intake') }],
    ['a kind nobody has seen is its last', (path) => { add(path, 'something_new') }],
    ['it checks its work once more, past its Stop', (path) => {
      for (const kind of ['started', 'assistant_message_committed', 'task_stream_linked', 'memory_reminder_child_session_linked']) add(path, 'run', { kind })
      add(path, 'task', { kind: 'started' })
    }],
    ['a shell line of the person\'s runs', (path) => { add(path, 'user_shell_command') }],
    ['a line is half written', (path) => { appendFileSync(path, '{"stream":') }],
    ['its last turn is further back than is read', (path) => { for (let at = 0; at < 4000; at++) add(path, 'workspace_branch') }],
  ])('not while %s', async (_name, then) => {
    const path = log(ID, ...over)
    then(path)
    expect(await museStands(home, ID)).toBe('working')
  })

  it('has none before its first prompt, or once it ended, as after /clear', async () => {
    expect(await museStands(home, ID)).toBeNull()
    const path = log(ID)
    expect(await museStands(home, ID)).toBeNull()
    // As it is made, and after /clear: what it writes of itself.
    for (const kind of ['command_intake', 'session_started']) add(path, kind)
    expect(await museStands(home, ID)).toBeNull()
    log(ID, ...over)
    add(path, 'session_end')
    expect(await museStands(home, ID)).toBeNull()
  })
})

it('has none without Muse', async () => {
  rmSync(home, { recursive: true })
  expect(await look([muse(42)]).owners()).toEqual([])
})

it('tells each session as its record comes, once, and none that were there', () => {
  open(ID, 42)
  const told: string[] = []
  let changed = (): void => {}
  let folders: readonly string[] = []
  const stop = watchMuse(home, (id) => { told.push(id) }, (at, on) => { folders = at; changed = on; return () => { told.push('stopped') } })
  expect(folders).toEqual([museRecords(home), join(home, 'runtime', 'muse'), join(home, 'runtime'), home])
  open(OTHER, 43)
  changed()
  changed()
  expect(told).toEqual([OTHER])
  // Closed, and opened again under its own id (`muse resume`).
  rmSync(join(museRecords(home), `${OTHER}.json`))
  changed()
  open(OTHER, 44)
  changed()
  expect(told).toEqual([OTHER, OTHER])
  stop()
  expect(told.at(-1)).toBe('stopped')
})

it('reads one whose log has no turn yet as idle', async () => {
  open(ID, 42)
  log(ID)
  expect(await look([muse(42)]).busy(ID)).toBe(false)
})

it('gives the answer after the last tool call of its own last turn', () => {
  const row = (id: string, kind: string, event: object) => JSON.stringify({ stream: { kind: 'session', id }, payload: { kind, event } })
  const lines = [
    row(ID, 'run', { kind: 'started', prompt: 'one' }), row(ID, 'run', { kind: 'assistant_message_committed', text: 'First.' }), row(ID, 'run', { kind: 'terminal' }),
    row(ID, 'run', { kind: 'started', prompt: 'two' }), row(ID, 'task', { kind: 'started' }),
    row(ID, 'run', { kind: 'assistant_message_committed', text: 'Let me look.' }), row(ID, 'run', { kind: 'assistant_tool_calls_committed' }),
    row(ID, 'run', { kind: 'assistant_message_committed', text: 'Renamed it.' }), row(OTHER, 'run', { kind: 'assistant_message_committed', text: 'A reminder.' }), 'not json',
  ]
  expect(lastMuseAnswer(lines, ID)).toBe('Renamed it.')
  expect(lastMuseAnswer(lines.slice(0, 4), ID)).toBeUndefined()
  expect(lastMuseAnswer(lines.slice(0, 7), ID)).toBe('Let me look.')
})
