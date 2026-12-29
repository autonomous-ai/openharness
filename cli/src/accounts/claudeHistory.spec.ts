import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, closeSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HISTORY_FOLDERS, HISTORY_LIMITS, MERGING, shareHistory } from './claudeHistory.js'

const PROJECT = '-Users-person-work-app'
const windows = process.platform === 'win32'
let root = '', source = '', home = '', other = ''
let logged: string[] = []
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-history-'))
  source = join(root, 'person', '.claude')
  home = join(root, 'claude-profiles', '1')
  other = join(root, 'claude-profiles', '2')
  for (const folder of [source, home, other]) mkdirSync(folder, { recursive: true })
  logged = []
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const put = (folder: string, path: string, text: string): void => {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), text)
}
const read = (folder: string, path: string): string => readFileSync(join(folder, path), 'utf8')
const share = (at = home, number: number | null = 1) => shareHistory({ home: at, source, number })
const transcript = `projects/${PROJECT}/session-1.jsonl`
const memory = (name: string): string => `projects/${PROJECT}/memory/${name}`
/** Every file under System default's folder, by its path, as it is. */
function files(folder = source, under = ''): Record<string, string> {
  const found: Record<string, string> = {}
  for (const entry of readdirSync(join(folder, under), { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(found, files(folder, path))
    else if (entry.isFile()) found[path] = readFileSync(join(folder, path), 'utf8')
  }
  return found
}
/** The same file or folder: by a link, or on Windows the prompts by a hard link. */
const leadsToSource = (name: string, at = home): boolean => {
  const [a, b] = [statSync(join(at, name), { bigint: true }), statSync(join(source, name), { bigint: true })]
  return a.ino === b.ino && a.dev === b.dev
}

describe("an added account's history", () => {
  it("is System default's, each of its folders by a link, and what is written there is every account's", async () => {
    put(source, transcript, '{"a":1}\n')
    expect(await share()).toEqual({ linked: HISTORY_FOLDERS.length + 1, moved: 0, kept: 0, left: 0 })
    for (const name of [...HISTORY_FOLDERS, 'history.jsonl']) expect(leadsToSource(name)).toBe(true)
    expect(read(home, transcript)).toBe('{"a":1}\n')
    await share(other, 2)
    put(other, 'plans/a-plan.md', 'the plan\n')
    expect(read(home, 'plans/a-plan.md')).toBe('the plan\n')
    expect(read(source, 'plans/a-plan.md')).toBe('the plan\n')
  })

  it('changes nothing the next time, and says nothing', async () => {
    await share()
    logged = []
    expect(await share()).toEqual({ linked: 0, moved: 0, kept: 0, left: 0 })
    expect(logged).toEqual([])
  })

  it('keeps `sessions`, the live processes of its own engines, apart', async () => {
    put(home, 'sessions/123.json', '{}')
    put(source, 'sessions/456.json', '{}')
    await share()
    expect(lstatSync(join(home, 'sessions')).isSymbolicLink()).toBe(false)
    expect(readdirSync(join(home, 'sessions'))).toEqual(['123.json'])
  })
})

describe('what the account held already (an earlier release, or an agent that ran there)', () => {
  it("moves into System default's, which only gains: nothing of it is changed or removed", async () => {
    put(source, transcript, 'theirs\n')
    put(source, 'todos/t1.json', '[1]')
    const before = files()
    put(home, `projects/${PROJECT}/session-2.jsonl`, 'mine\n')
    put(home, 'projects/-Users-person-other/session-3.jsonl', 'other project\n')
    put(home, 'todos/t2.json', '[2]')
    expect(await share()).toMatchObject({ linked: HISTORY_FOLDERS.length + 1, moved: 3, kept: 0, left: 0 })
    const after = files()
    for (const [path, text] of Object.entries(before)) expect(after[path]).toBe(text)
    expect(after[`projects/${PROJECT}/session-2.jsonl`]).toBe('mine\n')
    expect(after['projects/-Users-person-other/session-3.jsonl']).toBe('other project\n')
    expect(after['todos/t2.json']).toBe('[2]')
    // Nothing waits beside the links.
    expect(readdirSync(home).filter((name) => name.includes('harness-merge'))).toEqual([])
  })

  it('a file an engine has open is written on where it moved to', async () => {
    put(home, `projects/${PROJECT}/session-2.jsonl`, 'one\n')
    const open = openSync(join(home, `projects/${PROJECT}/session-2.jsonl`), 'a')
    let first
    try {
      first = await share()
      writeSync(open, 'two\n')
    } finally { closeSync(open) }
    // Windows renames no folder with a file open in it: it stays the account's, whole, for the next call.
    expect(first.left).toBe(process.platform === 'win32' ? 1 : 0)
    await share()
    expect([read(source, `projects/${PROJECT}/session-2.jsonl`), leadsToSource('projects')]).toEqual(['one\ntwo\n', true])
  })

  it.each([
    ['a conversation of its own', ''],
    ['one a switch copied, gone on with here', 'turn 1\n'],
  ])('%s, written by path as the pass runs, as Claude Code does, stays one file with every line in order', async (_, theirs) => {
    const path = `projects/${PROJECT}/session-2.jsonl`
    // The project is System default's too, and many entries move before this one.
    put(source, `projects/${PROJECT}/session-1.jsonl`, 'theirs\n')
    if (theirs) put(source, path, theirs)
    for (let n = 0; n < 30; n++) put(home, `projects/-a-${n}/s.jsonl`, `${n}\n`)
    put(home, path, 'turn 1\n')
    const written = ['turn 1']
    let running = true
    // An engine that appends a line at each turn of the loop, by its path under the account's folder, as long as the pass runs.
    const writer = (async () => {
      for (let n = 2; running; n++) {
        await new Promise((done) => setImmediate(done))
        try {
          appendFileSync(join(home, path), `turn ${n}\n`)
          written.push(`turn ${n}`)
        } catch (error) {
          // Its folder is between two names for a moment: the line is written at the next turn.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          n--
        }
      }
    })()
    try { await share() } finally { running = false }
    await writer
    expect(written.length).toBeGreaterThan(2)
    expect(read(source, path)).toBe(`${written.join('\n')}\n`)
    expect(readdirSync(home).filter((name) => name.includes('harness-merge'))).toEqual([])
  })

  it('a conversation a switch copied and that went on there takes the place of the shorter, and the shorter of it goes', async () => {
    put(source, transcript, 'turn 1\n')
    put(home, transcript, 'turn 1\nturn 2 on the account\n')
    put(source, `projects/${PROJECT}/session-9.jsonl`, 'turn 1\nturn 2 at home\n')
    put(home, `projects/${PROJECT}/session-9.jsonl`, 'turn 1\n')
    await share()
    expect(read(source, transcript)).toBe('turn 1\nturn 2 on the account\n')
    expect(read(source, `projects/${PROJECT}/session-9.jsonl`)).toBe('turn 1\nturn 2 at home\n')
    expect(readdirSync(home).filter((name) => name.includes('harness-merge'))).toEqual([])
  })

  it('a file of the same name with other words stays beside the link, kept, and System default\'s as it was', async () => {
    put(source, 'plans/p.md', 'theirs\n')
    put(home, 'plans/p.md', 'mine\n')
    expect(await share()).toMatchObject({ kept: 1, left: 0 })
    expect(read(source, 'plans/p.md')).toBe('theirs\n')
    expect(read(home, 'plans.harness-merge/p.md')).toBe('mine\n')
    expect(leadsToSource('plans')).toBe(true)
    // Kept at the next call too, and nothing fails for it.
    expect(await share()).toMatchObject({ kept: 1, left: 0 })
    expect(read(home, 'plans.harness-merge/p.md')).toBe('mine\n')
  })

  // Made again in System default's, a link that says its target from where it stands would lead somewhere else (#5900).
  it('a link of the account\'s is never made again in System default\'s: it stays beside the link, kept', async () => {
    put(root, 'elsewhere/notes.md', 'theirs\n')
    put(home, 'plans/p.md', 'mine\n')
    symlinkSync('../../elsewhere', join(home, 'plans', 'notes'), windows ? 'junction' : 'dir')
    expect(await share()).toMatchObject({ kept: 1, left: 0 })
    expect([readdirSync(join(source, 'plans')), read(source, 'plans/p.md')]).toEqual([['p.md'], 'mine\n'])
    expect(lstatSync(join(home, 'plans.harness-merge', 'notes')).isSymbolicLink()).toBe(true)
    expect(read(root, 'elsewhere/notes.md')).toBe('theirs\n')
  })

  // Renamed whole, a folder would take a link in it along, and one that says its target from where it stands would lead
  // somewhere else (#5900). What a call cut short left beside the link is moved by folder where System default has none.
  it('a folder holding a link moves entry by entry: the link stays beside the link, kept, and the rest comes', async () => {
    await share()
    put(home, 'elsewhere/notes.md', 'theirs\n')
    const waiting = join(home, `projects${MERGING}`, PROJECT)
    put(waiting, 'session-9.jsonl', '{"a":9}\n')
    symlinkSync('../../elsewhere', join(waiting, 'notes'), windows ? 'junction' : 'dir')
    expect(await share()).toMatchObject({ kept: 1, left: 0 })
    // Looked at, not followed: a link that leads nowhere from there is there all the same.
    expect([readdirSync(join(source, 'projects', PROJECT)), read(source, `projects/${PROJECT}/session-9.jsonl`)]).toEqual([['session-9.jsonl'], '{"a":9}\n'])
    expect(lstatSync(join(waiting, 'notes')).isSymbolicLink()).toBe(true)
    expect(read(home, 'elsewhere/notes.md')).toBe('theirs\n')
  })

  it("a memory joins System default's: beside its namesake with a line in the index, and the index's lines it lacks", async () => {
    put(source, memory('MEMORY.md'), '- [Style](style.md) — how they like it\n')
    put(source, memory('style.md'), 'short\n')
    put(home, memory('MEMORY.md'), '- [Style](style.md) — how they like it\n- [Release](release.md) — the window\n')
    put(home, memory('style.md'), 'long\n')
    put(home, memory('release.md'), '07:00-16:00\n')
    await share(home, 3)
    expect(read(source, memory('MEMORY.md'))).toBe('- [Style](style.md) — how they like it\n- [Release](release.md) — the window\n- [style.3.md](style.3.md) — from Account 3\n')
    expect([read(source, memory('style.md')), read(source, memory('style.3.md')), read(source, memory('release.md'))]).toEqual(['short\n', 'long\n', '07:00-16:00\n'])
    expect(readdirSync(home).filter((name) => name.includes('harness-merge'))).toEqual([])
  })

  it('of two accounts for one memory: neither is written over, and one with no number is named for that', async () => {
    put(source, memory('user.md'), 'default\n')
    put(home, memory('user.md'), 'one\n')
    put(other, memory('user.md'), 'two\n')
    await share(home, 1)
    await share(other, null)
    expect([read(source, memory('user.md')), read(source, memory('user.1.md')), read(source, memory('user.account.md'))]).toEqual(['default\n', 'one\n', 'two\n'])
  })

  it('cut short, goes on at the next call: what waited beside moves then', async () => {
    put(home, 'todos.harness-merge/t1.json', '[1]')
    symlinkSync(join(source, 'todos'), join(home, 'todos'), windows ? 'junction' : 'dir')
    mkdirSync(join(source, 'todos'))
    await share()
    expect(read(source, 'todos/t1.json')).toBe('[1]')
    expect(existsSync(join(home, 'todos.harness-merge'))).toBe(false)
  })

  // Windows takes no mode that refuses a write.
  it.skipIf(windows)('an entry that can\'t move leaves the rest moving: it waits beside for the next call', async () => {
    put(source, 'todos/held/a.json', '[0]')
    put(home, 'todos/held/b.json', '[1]')
    put(home, 'todos/t9.json', '[9]')
    chmodSync(join(source, 'todos', 'held'), 0o500)
    try {
      await share()
      expect([read(source, 'todos/t9.json'), read(home, 'todos/t9.json'), leadsToSource('todos')]).toEqual(['[9]', '[9]', true])
      expect(readdirSync(home).filter((name) => name.startsWith('todos.harness-merge'))).toEqual(['todos.harness-merge'])
    } finally { chmodSync(join(source, 'todos', 'held'), 0o700) }
    await share()
    expect([read(source, 'todos/held/b.json'), existsSync(join(home, 'todos.harness-merge'))]).toEqual(['[1]', false])
  })

  it('past what one call looks at, moves the rest at the next', async () => {
    vi.spyOn(HISTORY_LIMITS, 'entries', 'get').mockReturnValue(2)
    for (const n of [1, 2, 3, 4]) put(home, `todos/t${n}.json`, `[${n}]`)
    await share()
    expect(readdirSync(join(source, 'todos')).length).toBeLessThan(4)
    vi.restoreAllMocks()
    await share()
    expect(readdirSync(join(source, 'todos')).sort()).toEqual(['t1.json', 't2.json', 't3.json', 't4.json'])
  })
})

describe('the prompts typed (history.jsonl)', () => {
  it('the lines System default lacks come at its end, once, and the file is a link to it', async () => {
    put(source, 'history.jsonl', '{"p":"a"}\n{"p":"b"}')
    put(home, 'history.jsonl', '{"p":"b"}\n{"p":"c"}\n')
    await share()
    expect(read(source, 'history.jsonl')).toBe('{"p":"a"}\n{"p":"b"}\n{"p":"c"}\n')
    appendFileSync(join(home, 'history.jsonl'), '{"p":"d"}\n')
    expect(read(source, 'history.jsonl')).toBe('{"p":"a"}\n{"p":"b"}\n{"p":"c"}\n{"p":"d"}\n')
    await share()
    expect(read(source, 'history.jsonl')).toBe('{"p":"a"}\n{"p":"b"}\n{"p":"c"}\n{"p":"d"}\n')
  })
})

describe('the prompts typed, set aside', () => {
  it('are kept while an engine that opened them before still writes there, and go once a call finds nothing new', async () => {
    put(home, 'history.jsonl', '{"p":"a"}\n')
    const open = openSync(join(home, 'history.jsonl'), 'a')
    try {
      await share()
      writeSync(open, '{"p":"late"}\n')
    } finally { closeSync(open) }
    await share()
    expect(read(source, 'history.jsonl')).toBe('{"p":"a"}\n{"p":"late"}\n')
    await share()
    expect(readdirSync(home).filter((name) => name.startsWith('history.jsonl.') && name !== 'history.jsonl.harness-link')).toEqual([])
    expect(read(source, 'history.jsonl')).toBe('{"p":"a"}\n{"p":"late"}\n')
  })

  it.skipIf(windows)('one that can\'t be read leaves the prompts linked all the same, and waits', async () => {
    put(home, 'history.jsonl.harness-merge', '{"p":"held"}\n')
    chmodSync(join(home, 'history.jsonl.harness-merge'), 0o000)
    try {
      await share()
      expect(leadsToSource('history.jsonl')).toBe(true)
    } finally { chmodSync(join(home, 'history.jsonl.harness-merge'), 0o600) }
    await share()
    expect(read(source, 'history.jsonl')).toBe('{"p":"held"}\n')
  })

  it('from calls cut short come in the order they were set aside, the tenth after the second', async () => {
    for (const [suffix, n] of [['', 1], ['-2', 2], ['-10', 10]] as const) put(home, `history.jsonl.harness-merge${suffix}`, `{"p":${n}}\n`)
    symlinkSync(join(source, 'history.jsonl'), join(home, 'history.jsonl'))
    await share()
    expect(read(source, 'history.jsonl')).toBe('{"p":1}\n{"p":2}\n{"p":10}\n')
  })
})

describe('the prompts on Windows, a hard link with a record of it', () => {
  it.runIf(windows)('without its record, made by no hard link: one that can\'t be written leaves the file the account\'s', async () => {
    put(home, 'history.jsonl', '{"p":"own"}\n')
    mkdirSync(join(home, 'history.jsonl.harness-link'))
    await share()
    expect([leadsToSource('history.jsonl'), read(home, 'history.jsonl')]).toEqual([false, '{"p":"own"}\n'])
  })

  it.runIf(windows)('linked with no record yet: the record is written', async () => {
    await share()
    rmSync(join(home, 'history.jsonl.harness-link'))
    await share()
    expect(existsSync(join(home, 'history.jsonl.harness-link'))).toBe(true)
  })
})

describe('what is not a history folder of its own', () => {
  it('stays as it is, each counted by its kind: a link elsewhere, a file', async () => {
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, join(home, 'plans'), windows ? 'junction' : 'dir')
    writeFileSync(join(home, 'todos'), 'not a folder')
    expect(await share()).toMatchObject({ left: 2 })
    expect(realpathSync(join(home, 'plans'))).toBe(realpathSync(elsewhere))
    expect(read(home, 'todos')).toBe('not a folder')
    expect(logged.join('\n')).toMatch(/\[accounts\] claude history · linked \d+ · moved 0 · kept 0 · left 2 · not a folder · its own link/)
    expect(logged.join('\n')).not.toContain(PROJECT)
  })

  it('a System default that can\'t be made is counted, and nothing else is done', async () => {
    rmSync(join(root, 'person'), { recursive: true })
    writeFileSync(join(root, 'person'), 'a file where its folder would be')
    expect(await share()).toMatchObject({ linked: 0, left: 1 })
    expect(readdirSync(home)).toEqual([])
  })
})

// One place by two names: System default's folder a link into the account's, or the account's folder System default's own.
// Nothing moves, as a move there would take a conversation's only name (#5934).
describe('a System default that is the account\'s own place', () => {
  const link = windows ? 'junction' : 'dir'
  it("System default's folder a link to the account's: nothing moves, and the conversation stays", async () => {
    put(home, transcript, 'mine\n')
    symlinkSync(join(home, 'projects'), join(source, 'projects'), link)
    expect(await share()).toMatchObject({ left: 1 })
    expect(lstatSync(join(home, 'projects')).isDirectory()).toBe(true)
    expect([read(home, transcript), readdirSync(home).filter((name) => name.includes('.harness-merge'))]).toEqual(['mine\n', []])
    expect(logged.join('\n')).toMatch(/left 1 · same place/)
  })

  it("a link to what waits beside from a call before: nothing of it is removed", async () => {
    put(home, `projects.harness-merge/${PROJECT}/session-1.jsonl`, 'waiting\n')
    symlinkSync(join(home, 'projects.harness-merge'), join(source, 'projects'), link)
    await share()
    expect(read(home, `projects.harness-merge/${PROJECT}/session-1.jsonl`)).toBe('waiting\n')
  })

  it("the account's folder System default's own: nothing is moved or linked", async () => {
    put(source, transcript, 'mine\n')
    const before = readdirSync(source).sort()
    expect(await share(source)).toMatchObject({ linked: 0, moved: 0 })
    expect([readdirSync(source).sort(), lstatSync(join(source, 'projects')).isDirectory(), read(source, transcript)]).toEqual([before, true, 'mine\n'])
  })

  // A file link needs a right on Windows that a person rarely has.
  it.skipIf(windows)("System default's prompts a link to what waits beside: those prompts stay, at every call", async () => {
    put(home, 'history.jsonl.harness-merge', '{"p":"a"}\n')
    symlinkSync(join(home, 'history.jsonl.harness-merge'), join(source, 'history.jsonl'))
    await share()
    await share()
    expect(read(home, 'history.jsonl.harness-merge')).toBe('{"p":"a"}\n')
    expect(logged.join('\n')).toMatch(/same place/)
  })

  it("an account's folder inside System default's: nothing is moved or linked", async () => {
    const inside = join(source, 'nested')
    put(inside, transcript, 'mine\n')
    expect(await share(inside)).toMatchObject({ linked: 0, moved: 0 })
    expect([lstatSync(join(inside, 'projects')).isDirectory(), read(inside, transcript)]).toEqual([true, 'mine\n'])
  })
})

describe('removing the account', () => {
  it('removes its links, never the history they lead to', async () => {
    put(home, transcript, 'mine\n')
    put(home, 'history.jsonl', '{"p":"a"}\n')
    await share()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    expect(read(source, transcript)).toBe('mine\n')
    expect(read(source, 'history.jsonl')).toBe('{"p":"a"}\n')
    expect(statSync(join(source, 'projects')).isDirectory()).toBe(true)
  })
})
