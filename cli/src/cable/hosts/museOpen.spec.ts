/** Which process has which Muse Code conversation open, from the records Muse keeps of its open sessions. */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OpenSessions, SessionRows } from '../../lib/sessionSearch/external.js'
import type { ProcessView, RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { lastMuseAnswer, museLog, museOver, museRecords, museStands, MuseTold, openMuse, watchMuse, watchMuseStarts } from './museOpen.js'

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
/** The first line of a 1.5.5 log: no record of a stream, but a frame of several. */
const FRAME = `${JSON.stringify({ retained_frame: 'session_permission_transaction', frame_schema_version: 1, children: [] })}\n`
/** What Muse writes as its permissions change: one line without a stream of its own, around what happened. */
const permissions = (id = ID, type = 'runtime.session.permission_profile_committed') => `${JSON.stringify({
  retained_frame: 'session_permission_transaction', frame_schema_version: 1,
  children: [type, 'runtime.session.permission_command_settled'].map((payload_type, child_index) => (
    { child_index, record_json: JSON.stringify({ stream: { kind: 'session', id }, payload_type, payload: {} }) })),
})}\n`
function log(id: string, ...events: Record<string, unknown>[]): string {
  const folder = join(home, 'sessions', '2026', '12', '30', id)
  mkdirSync(folder, { recursive: true })
  const row = (payload: object) => JSON.stringify({ stream: { kind: 'session', id }, recorded_at: AT * 1000, payload }) + '\n'
  writeFileSync(join(folder, 'session.jsonl'), FRAME + row({ kind: 'metadata', record: { workspace_root: '/work/notes' } }) + events.map((event) => row({ kind: 'run', event })).join(''))
  return join(folder, 'session.jsonl')
}
const muse = (pid: number, over: Partial<RunningProcess> = {}): RunningProcess =>
  ({ pid, ppid: 1, executable: 'muse-bin-1.5.5-R11585.1', args: '/x/muse-bin-1.5.5-R11585.1', started: AT, ...over })

function look(rows: RunningProcess[], cwds: Record<number, string> = {}, asked: number[][] = [], told = new MuseTold(() => home),
  platform: NodeJS.Platform = 'linux') {
  const view: ProcessView = {
    list: async () => rows, openFiles: async () => new Map(), openFilesOf: async () => new Map(), alive: () => true,
    cwds: async (pids) => { asked.push([...pids]); return new Map(pids.flatMap((pid) => cwds[pid] ? [[pid, cwds[pid]] as const] : [])) },
  }
  const providers = [openMuse({ home: () => home, told, platform })]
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

it('reads its turn from its log once it has one', async () => {
  open(ID, 42)
  const path = log(ID, { kind: 'started', prompt: 'x' })
  const muses = look([muse(42)], { 42: '/work/letters' })
  expect((await muses.rows()).get(ID)).toMatchObject({ cwd: '/work/letters', transcriptPath: path })
  expect(await muses.busy(ID)).toBe(true)
  log(ID, { kind: 'started', prompt: 'x' }, { kind: 'terminal' })
  expect(await muses.busy(ID)).toBe(false)
  expect(await museLog(home, ID)).toBe(path)
})

it('reads its first turn from the log that came since the look that found it', async () => {
  open(ID, 42)
  const provider = openMuse({ home: () => home, told: new MuseTold(() => home) })
  const [claim] = await provider.owners!({ list: async () => [muse(42)], alive: () => true, cwds: async () => new Map([[42, '/w']]) } as unknown as ProcessView)
  expect(await provider.busy!({ engine: 'muse', ...claim } as never)).toBe(false)
  log(ID, { kind: 'started', prompt: 'x' })
  expect(await provider.busy!({ engine: 'muse', ...claim } as never)).toBe(true)
})

it('gives the last look\'s rows while the next one runs', async () => {
  open(ID, 42)
  const provider = openMuse({ home: () => home, told: new MuseTold(() => home) })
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

const write = (id: string, payload: object, at = AT, stream = id): void =>
  appendFileSync(join(home, 'sessions', '2026', '12', '30', id, 'session.jsonl'), `${JSON.stringify({ stream: { kind: 'session', id: stream }, recorded_at: at * 1000, payload })}\n`)
/** What Muse 1.5.5 writes as it opens a conversation, made or resumed, and as it leaves one. */
const opened = (id: string, at = AT + 2000, stream = id): void => write(id, { kind: 'session_started' }, at, stream)
const ended = (id: string): void => write(id, { kind: 'session_end' })

// On Windows Muse 1.5.5 keeps no record of its open sessions: a hook's caller is the process, and the log says since when
// the conversation is open.
describe('one a hook told of, where Muse keeps no record', () => {
  beforeEach(() => { rmSync(museRecords(home), { recursive: true }) })
  const told = (...hooks: [string, number, number][]): MuseTold => {
    const all = new MuseTold(() => home)
    hooks.forEach((hook) => { all.tell(...hook) })
    return all
  }
  const owners = (all: MuseTold, ...rows: RunningProcess[]) => look(rows, {}, [], all).owners()

  it('is listed by the hook\'s process and its log\'s folder, asking no process for it', async () => {
    const path = log(ID, { kind: 'started', prompt: 'x' })
    const asked: number[][] = []
    const muses = look([muse(42)], {}, asked, told([ID, 42, AT + 3000]))
    expect(await muses.owners()).toEqual([[ID, 42]])
    expect((await muses.rows()).get(ID)).toMatchObject({ cwd: '/work/notes', transcriptPath: path })
    expect(asked).toEqual([])
  })

  it('gives a process the conversation it went on to, once the one before ended', async () => {
    log(ID)
    const all = told([ID, 42, AT + 1000])
    log(OTHER)
    opened(OTHER, AT + 9000)
    ended(ID)
    all.tell(OTHER, 42, AT + 9500)
    expect(await owners(all, muse(42))).toEqual([[OTHER, 42]])
    // And back (`/resume`).
    ended(OTHER)
    opened(ID, AT + 12_000)
    // No hook has said yet where it is open now.
    expect(await owners(all, muse(42))).toEqual([])
    all.tell(ID, 42, AT + 12_500)
    expect(await owners(all, muse(42))).toEqual([[ID, 42]])
  })

  it('is no old conversation a hook names for a running Muse', async () => {
    log(ID)
    ended(ID)
    // Ended.
    expect(await owners(told([ID, 42, AT + 9000]), muse(42))).toEqual([])
    // Left open by a Muse that was killed before this one started.
    log(OTHER)
    expect(await owners(told([OTHER, 42, AT + 60_000]), muse(42, { started: AT + 50_000 }))).toEqual([])
    // Left open while this one ran, which has one of its own since: that is listed, and neither is sure enough to type into.
    log(ID)
    opened(ID, AT + 8000)
    for (const hooks of [[[OTHER, 42, AT + 1000], [ID, 42, AT + 9000]], [[ID, 42, AT + 9000], [OTHER, 42, AT + 9500]]] as [string, number, number][][]) {
      expect(await owners(told(...hooks), muse(42))).toEqual([[ID, 42]])
      expect(await told(...hooks).open([muse(42)])).toEqual([expect.objectContaining({ id: ID, unsure: true })])
    }
    ended(OTHER)
    expect((await told([OTHER, 42, AT + 1000], [ID, 42, AT + 9000]).open([muse(42)]))[0].unsure).toBeUndefined()
  })

  it('stays with its process where a hook names another, as one whose climb failed names the shell that ran it', async () => {
    log(ID)
    const all = told([ID, 9999, AT + 900], [ID, 42, AT + 1000], ...Array.from({ length: 10 }, (_, at): [string, number, number] => [ID, 9000 + at, AT + 2000 + at]))
    expect(await owners(all, muse(42))).toEqual([[ID, 42]])
    // Two live Muses named: listed where it was first heard, and not sure.
    expect((await all.open([muse(42)]))[0].unsure).toBeUndefined()
    expect(await all.open([muse(42), muse(9001)])).toEqual([expect.objectContaining({ id: ID, pid: 42, unsure: true })])
    // Taken up by another once its first is gone.
    opened(ID, AT + 20_000)
    all.tell(ID, 43, AT + 21_000)
    expect(await owners(all, muse(42), muse(43))).toEqual([[ID, 43]])
  })

  it('takes no process but a Muse at a screen of the person\'s own', async () => {
    log(ID)
    const all = told([ID, 42, AT + 1000])
    for (const row of [muse(42, { executable: 'cmd.exe', args: 'cmd.exe' }), muse(42, { args: '/x/muse-bin-1.5.5-R11585.1 exec hi' }), muse(43)]) expect(await owners(all, row)).toEqual([])
    expect(await owners(all, muse(42, { ppid: 7 }), { pid: 7, ppid: 1, executable: 'harness-pty.exe', args: '', started: AT })).toEqual([])
  })

  it('is told by its own stream alone, and by a log that is there', async () => {
    const all = told([ID, 42, AT + 3000], ['../../x', 42, AT + 3000])
    expect(await owners(all, muse(42))).toEqual([])
    log(ID)
    write(ID, { kind: 'session_end' }, AT, OTHER)
    expect(await owners(all, muse(42))).toEqual([[ID, 42]])
    expect(await owners(told(), muse(42))).toEqual([])
  })

  it('reads a log on from where it was read, and from its start once it is another', async () => {
    log(ID, { kind: 'started' }, { kind: 'terminal' })
    const all = told([ID, 42, AT + 3000])
    expect(await owners(all, muse(42))).toEqual([[ID, 42]])
    ended(ID)
    expect(await owners(all, muse(42))).toEqual([])
    log(ID)
    expect(await owners(all, muse(42))).toEqual([[ID, 42]])
  })

  it('is kept of the newest 200', async () => {
    const ids = Array.from({ length: 210 }, (_, at) => `01a2c653-0000-7000-8000-${String(at).padStart(12, '0')}`)
    ids.forEach((id) => { log(id) })
    const all = told(...ids.map((id, at): [string, number, number] => [id, 100 + at, AT + 1000]), [ids[10], 110, AT + 2000])
    const listed = await owners(all, ...ids.map((_, at) => muse(100 + at)))
    expect(listed).toHaveLength(200)
    expect(listed).toContainEqual([ids[10], 110])
    expect(listed).not.toContainEqual([ids[9], 109])
  })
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
  const add = (path: string, kind: string, event?: object, id = ID, record?: object, times = 1): void =>
    appendFileSync(path, `${JSON.stringify({ stream: { kind: 'session', id }, payload: { kind, ...(event && { event }), ...(record && { record }) } })}\n`.repeat(times))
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
    appendFileSync(path, permissions())
    for (const command of ['/help', '/theme', '/permissions', '/model', '/status']) add(path, 'command_invoked', undefined, ID, { command })
    for (const kind of ['workspace_branch', 'goal_handoff_safety', 'user_shell_command']) add(path, kind)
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
    ['a turn began while a shell line ran', (path) => { add(path, 'user_shell_command'); add(path, 'run', { kind: 'started', prompt: 'y' }); add(path, 'user_shell_result') }],
    ['a shell line of the person\'s runs', (path) => { add(path, 'user_shell_command') }],
    ['a line cannot be read', (path) => { appendFileSync(path, 'no record\n') }],
    ['a line names no stream', (path) => { appendFileSync(path, FRAME) }],
    ['another\'s permissions change', (path) => { appendFileSync(path, permissions(OTHER)) }],
    ['a line holds more than its permissions', (path) => { appendFileSync(path, permissions(ID, 'runtime.session.other')) }],
    ['its permissions change in a turn', (path) => { add(path, 'run', { kind: 'started', prompt: 'y' }); appendFileSync(path, permissions()) }],
    ['a command that may take a while was given', (path) => { add(path, 'command_invoked', undefined, ID, { command: '/compact' }) }],
    ['a line is half written', (path) => { appendFileSync(path, '{"stream":') }],
    ['its last turn is further back than is read', (path) => add(path, 'workspace_branch', undefined, ID, undefined, 4000)],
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
    // Taken up again, nothing typed into it yet.
    for (const kind of ['command_intake', 'route_facts', 'session_resumed', 'startup_phases']) add(path, kind)
    expect(await museStands(home, ID)).toBeNull()
  })

  it('has a turn over by its own run, and by its Stop where the log cannot say', async () => {
    expect(await museOver(home, ID)).toBe(true)
    const path = log(ID, ...over)
    expect(await museOver(home, ID)).toBe(true)
    add(path, 'run', { kind: 'started', prompt: 'y' })
    expect(await museOver(home, ID)).toBe(false)
    add(path, 'run', { kind: 'terminal' }, OTHER)
    expect(await museOver(home, ID)).toBe(false)
    add(path, 'run', { kind: 'terminal' })
    expect(await museOver(home, ID)).toBe(true)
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

it('tells the first record ever on a computer, waiting for its folders from below the profile', () => {
  const profile = join(home, 'profile'), data = join(profile, '.local', 'share', 'muse')
  const told: string[] = []
  let changed = (): void => {}
  let folders: readonly string[] = []
  watchMuse(data, (id) => { told.push(id) }, (at, on) => { folders = at; changed = on; return () => {} }, profile)
  expect(folders).toEqual([museRecords(data), join(data, 'runtime', 'muse'), join(data, 'runtime'), data,
    join(profile, '.local', 'share'), join(profile, '.local')])
  changed()
  expect(told).toEqual([])
  mkdirSync(museRecords(data), { recursive: true })
  writeFileSync(join(museRecords(data), `${ID}.json`), '{}')
  changed()
  expect(told).toEqual([ID])
  // Said with a slash at its end, or kept elsewhere: the same folders, and the list ends.
  for (const [at, last] of [[`${data}/`, join(profile, '.local')], [`${join(home, 'elsewhere')}/`, join(home, 'elsewhere')]]) {
    watchMuse(at, () => {}, (listed) => { folders = listed; return () => {} }, `${profile}/`)
    expect(folders.at(-1)).toBe(last)
  }
})

it('ends its list for a home said from where the process runs, too', () => {
  // The process runs in a folder of the profile: the list goes up past the folder it runs in.
  const profile = dirname(process.cwd())
  const lists: (readonly string[])[] = []
  const list = (at: readonly string[]): (() => void) => { lists.push(at); return () => {} }
  for (const at of ['muse', resolve('muse')]) {
    watchMuse(at, () => {}, list, profile)
    watchMuseStarts(at, () => {}, list, profile)
  }
  expect(lists.slice(0, 2)).toEqual(lists.slice(2))
  expect([lists[0].at(-1), lists[1].at(-1)]).toEqual([process.cwd(), profile])
})

it('tells each start of a Muse by the file it makes in its own folder, waiting for that folder from the profile', () => {
  // Muse 1.5.5 on Windows writes local-tracing\\bootstrap\\cli-<id>.log within a second of its start, before any question.
  const profile = join(home, 'profile'), data = join(profile, '.local', 'share', 'muse'), bootstrap = join(data, 'local-tracing', 'bootstrap')
  let starts = 0
  let changed = (_file?: string): void => {}
  let folders: readonly string[] = []
  const stop = watchMuseStarts(data, () => { starts++ }, (at, on) => { folders = at; changed = on; return () => { starts = -1 } }, profile)
  // Never opened on this computer: its folders are not there, and the watch waits on the nearest one that is.
  expect(folders).toEqual([bootstrap, join(data, 'local-tracing'), data, join(profile, '.local', 'share'), join(profile, '.local'), profile])
  changed('NTUSER.DAT')
  expect(starts).toBe(0)
  mkdirSync(bootstrap, { recursive: true })
  writeFileSync(join(bootstrap, 'cli-01.log'), '')
  changed('.local')
  expect(starts).toBe(1)
  changed('cli-02.log')
  expect(starts).toBe(2)
  stop()
  expect(starts).toBe(-1)
  // Kept elsewhere than under the profile: its own folders alone.
  watchMuseStarts(join(home, 'elsewhere'), () => {}, (at) => { folders = at; return () => {} }, profile)
  expect(folders).toEqual([join(home, 'elsewhere', 'local-tracing', 'bootstrap'), join(home, 'elsewhere', 'local-tracing'), join(home, 'elsewhere')])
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

// On Windows Muse 1.5.5 names its conversation to nobody before its first prompt: no record, no hook, no log. The process
// alone is listed, by its folder, until its first hook names the conversation (observed.ts joins the two).
describe('one never prompted, on Windows', () => {
  beforeEach(() => { rmSync(museRecords(home), { recursive: true }) })
  const owners = (rows: RunningProcess[], cwds: Record<number, string> = { 42: 'C:\\work\\letters', 43: 'C:\\work\\letters' }, told?: MuseTold) =>
    look(rows, cwds, [], told, 'win32')
  const unprompted = (pid: number, started = AT) => `process:${pid}:${started}`

  it('is listed by its process, at its folder, with no log', async () => {
    const muses = owners([muse(42)])
    expect(await muses.owners()).toEqual([[unprompted(42), 42]])
    expect((await muses.rows()).get(unprompted(42))).toMatchObject({ cwd: 'C:\\work\\letters', transcriptPath: null, engine: 'muse' })
    expect(await muses.busy(unprompted(42))).toBe(false)
  })

  it('is two rows for two in one folder, told apart by process and start', async () => {
    expect(await owners([muse(42), muse(43, { started: AT + 7 })]).owners()).toEqual([[unprompted(42), 42], [unprompted(43, AT + 7), 43]])
  })

  it('gives way to the conversation a hook named in that process', async () => {
    log(ID, { kind: 'started', prompt: 'x' })
    write(ID, { kind: 'session_started' }, AT + 2000)
    const told = new MuseTold(() => home)
    told.tell(ID, 42, AT + 3000)
    expect(await owners([muse(42)], {}, told).owners()).toEqual([[ID, 42]])
  })

  it('is none outside Windows, where Muse keeps a record from its start', async () => {
    expect(await look([muse(42)], { 42: '/w' }).owners()).toEqual([])
  })

  // Muse 1.5.5's own list (`muse --help`). A sign-in stands for as long as its page in the browser is open.
  it.each(['login', '--provider meta login', 'logout', 'auth', 'mcp list', 'usage', 'skills list', 'plugins', 'sandbox windows setup', 'sessions',
    'export x', 'trace x', 'schema', 'config x', 'voice a.wav', 'attach', 'attach --stdio', 'session-message list', 'init', 'model-profile'])(
    'is no command that holds no conversation of its own: muse %s', async (args) => {
      expect(await owners([muse(42, { args: `muse-bin.exe ${args}` })]).owners()).toEqual([])
    })
  it.each(['--yolo', 'resume --last', '"export the notes"', '--model m "login page"', 'hello'])('is one at its screen: muse %s', async (args) => {
    expect(await owners([muse(42, { args: `muse-bin.exe ${args}` })]).owners()).toHaveLength(1)
  })

  it('is no Muse with no screen, none in a Harness pane, none in an agent\'s own shell, none of an unknown start or folder', async () => {
    const host = { pid: 7, ppid: 1, executable: 'harness-pty.exe', args: 'harness-pty.exe serve', started: AT - 9000 }
    const agent = { pid: 8, ppid: 1, executable: 'claude.exe', args: 'claude.exe', started: AT - 9000 }
    const shell = { pid: 9, ppid: 8, executable: 'bash.exe', args: 'bash.exe -c muse', started: AT - 5000 }
    expect(await owners([muse(42, { args: '/x/muse-bin-1.5.5-R11585.1 exec hello' })]).owners()).toEqual([])
    expect(await owners([muse(42, { ppid: 7 }), host]).owners()).toEqual([])
    expect(await owners([muse(42, { ppid: 9 }), shell, agent]).owners()).toEqual([])
    // Another Muse's shell line.
    expect(await owners([muse(42, { ppid: 9 }), { ...shell, ppid: 40 }, muse(40, { started: AT - 9000 })]).owners())
      .toEqual([])
    expect(await owners([muse(42, { started: undefined })]).owners()).toEqual([])
    expect(await owners([muse(42)], {}).owners()).toEqual([])
    // Muse's launcher, a terminal of the person's, an editor's terminal: as Muse 1.5.5 runs on Windows (measured).
    const chain = (app: string) => [
      muse(42, { ppid: 20 }),
      { pid: 20, ppid: 21, executable: 'powershell.exe', args: 'powershell -NoProfile -ExecutionPolicy Bypass -File C:\\Users\\a\\AppData\\Local\\Programs\\muse\\.muse-launcher.ps1 --provider echo', started: AT - 1000 },
      { pid: 21, ppid: 22, executable: 'cmd.exe', args: 'C:\\Windows\\system32\\cmd.exe /c C:\\Users\\a\\AppData\\Local\\Programs\\muse\\muse.cmd', started: AT - 2000 },
      { pid: 22, ppid: 23, executable: 'pwsh.exe', args: 'pwsh.exe', started: AT - 3000 },
      { pid: 23, ppid: 1, executable: app, args: `"C:\\Program Files\\${app}" --type=terminal`, started: AT - 4000 },
    ]
    for (const app of ['WindowsTerminal.exe', 'OpenConsole.exe', 'conhost.exe', 'Code.exe', 'Cursor.exe', 'explorer.exe']) {
      expect(await owners(chain(app)).owners(), app).toEqual([[unprompted(42), 42]])
    }
    // Windows' shell by its short name, which is Command Code's program's too.
    for (const args of ['cmd /k "C:\\Users\\a\\AppData\\Local\\Programs\\muse\\muse.cmd" --provider echo', 'cmd', 'cmd.exe /k muse']) {
      expect(await owners([muse(42, { ppid: 9 }), { ...shell, ppid: 1, executable: 'cmd.exe', args }]).owners(), args)
        .toEqual([[unprompted(42), 42]])
    }
    // A shell of the person's own, whose parent pid a later agent took, is no agent's.
    expect(await owners([muse(42, { ppid: 9 }), { ...shell, ppid: 1 }, { ...agent, pid: 1, started: AT + 1000 }]).owners())
      .toEqual([[unprompted(42), 42]])
  })
})
