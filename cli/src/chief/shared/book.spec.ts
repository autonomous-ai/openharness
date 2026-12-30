// Chief's files as every computer has them: two copies that join, whoever writes and whatever cuts in.
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileLockBusy } from '../../lib/fileLock.js'
import { setProcessTableSource } from '../../lib/processTable.js'
import { Book, empty, holding, KINDS, none, TALK_DAYS, writtenAt, type Have, type Line } from './book.js'

const root = mkdtempSync(join(tmpdir(), 'chief-book-'))
let folders = 0, clock: number
const now = () => clock
const folder = () => join(root, `f${++folders}`)
const book = (at = folder()) => new Book(at, now)
beforeEach(() => { clock = Date.parse('2026-12-29T03:00:00.000Z') })
afterEach(() => { for (let i = 1; i <= folders; i++) rmSync(join(root, `f${i}`), { recursive: true, force: true }) })

const decision = (id: string, more: object = {}) => ({ id, t: '2026-12-29T03:00:00.000Z', agent: 'a', options: ['Yes', 'No'], question: 'Tonight?', facts: [], spoken: 'Tonight?', why: 'x', ...more })
const talk = (heard: string) => ({ t: new Date(clock).toISOString(), heard, said: 'ok' })
/** What [b] has not told yet, of every kind. */
const news = (b: Book): Line[] => { const lines: Line[] = []; for (const kind of KINDS) b.news(kind, (line) => lines.push(line)); return lines }
const file = (b: Book, kind: string) => readFileSync(join(b.folder, `${kind}.jsonl`), 'utf8')
const said = (b: Book) => file(b, 'talk').trim().split('\n').map((line) => (JSON.parse(line) as { heard: string }).heard)
/** What [from] has and [to] lacks, given in pages of [bytes]; how many pages it took. */
function give(from: Book, to: Book, bytes = 1e6): number {
  for (let pages = 1; ; pages++) {
    from.readOn()
    to.readOn()
    const base = to.have(), { lines, more } = from.after(base, bytes)
    to.take(lines, base)
    if (!more) return pages
  }
}

describe('a line', () => {
  it('begins with where and when it was written, and is only its own reader\'s', () => {
    const a = book()
    const written = a.write('decisions', decision('d1-abc'))
    expect(written).toEqual({ ...decision('d1-abc'), on: a.me, n: 1, w: '2026-12-29T03:00:00.000Z' })
    expect(file(a, 'decisions')).toBe(`{"on":"${a.me}","n":1,"w":"2026-12-29T03:00:00.000Z",${JSON.stringify(decision('d1-abc')).slice(1)}\n`)
    if (process.platform !== 'win32') expect(statSync(join(a.folder, 'decisions.jsonl')).mode & 0o777).toBe(0o600)
    expect(news(a)).toEqual([])
    // What it was made from may hold the marks of an older line.
    expect(a.write('decisions', written)).toMatchObject({ on: a.me, n: 2 })
  })

  it('is never from before the line it changes, whatever this computer\'s clock says', () => {
    expect(writtenAt(5, '2026-12-29T03:00:00.000Z')).toBe('2026-12-29T03:00:00.001Z')
    clock -= 60_000
    expect(book().write('decisions', decision('d1-abc'), '2026-12-29T03:00:00.000Z').w).toBe('2026-12-29T03:00:00.001Z')
  })

  it('cut by a crash takes no other with it, and is counted', () => {
    const a = book()
    a.write('talk', talk('one'))
    appendFileSync(join(a.folder, 'talk.jsonl'), '{"on":"')
    const again = new Book(a.folder, now)
    expect(again.write('talk', talk('two')).n).toBe(2)
    expect(again.broken('talk')).toBe(1)
    expect(news(new Book(a.folder, now)).map((line) => line.heard)).toEqual(['one', 'two'])
  })
})

it('a line cut anywhere keeps no number: the next one is read after a restart, and one of another computer is given again', () => {
  const a = book(), other = book()
  a.write('decisions', decision('d1-abc'))
  a.write('decisions', decision('d2-abc'))
  give(a, other)
  for (const { folder: at } of [a, other]) truncateSync(join(at, 'decisions.jsonl'), statSync(join(at, 'decisions.jsonl')).size - 20)
  expect(book(a.folder).write('decisions', decision('d1-abc', { how: 'said' })).n).toBe(2)
  expect(news(book(a.folder)).map(({ id, how }) => [id, how])).toEqual([['d1-abc', undefined], ['d1-abc', 'said']])
  give(book(a.folder), book(other.folder))
  expect(news(book(other.folder)).map(({ id, how }) => [id, how])).toEqual([['d1-abc', undefined], ['d1-abc', 'said']])
})

it('a time that is none is no line', () => {
  const b = book()
  b.take({ ...empty(), decisions: [`{"on":"zzzzzzzz","n":1,"w":"2026-13-99T99:99:99.999Z",${JSON.stringify(decision('d1-abc')).slice(1)}`] }, none())
  expect(news(b)).toEqual([])
})

describe('what is given away', () => {
  it('is on the disk first: each file that has grown, once, whoever wrote in it', async () => {
    const chief = book(), devices = book(chief.folder)
    chief.write('talk', talk('one'))
    const handle = await open(join(chief.folder, 'talk.jsonl'), 'r+')
    const synced = vi.spyOn(Object.getPrototypeOf(handle) as FileHandle, 'datasync')
    await handle.close()
    // Nothing is known of it before it was read.
    await devices.kept()
    expect(synced).toHaveBeenCalledTimes(0)
    devices.readOn()
    await devices.kept(); await devices.kept()
    expect(synced).toHaveBeenCalledTimes(1)
    chief.write('talk', talk('two')); chief.write('rules', { rule: 'x', kept: true })
    devices.readOn()
    await devices.kept()
    expect(synced).toHaveBeenCalledTimes(3)
    // Written anew, as talk is after a month.
    const text = file(chief, 'talk')
    rmSync(join(chief.folder, 'talk.jsonl')); writeFileSync(join(chief.folder, 'talk.jsonl'), text)
    devices.readOn()
    await devices.kept()
    expect(synced).toHaveBeenCalledTimes(4)
    synced.mockRestore()
  })
})

describe('two copies', () => {
  it('join by what each lacks, and the same given twice is one', () => {
    const [a, b] = [book(), book()]
    a.write('talk', talk('a1')); a.write('decisions', decision('d1-aaa'))
    b.write('talk', talk('b1')); b.write('rules', { rule: 'No Friday releases.' })
    give(a, b); give(b, a); give(a, b); give(b, a)
    for (const one of [a, b]) {
      expect(said(one).sort()).toEqual(['a1', 'b1'])
      expect(one.have()).toEqual({ decisions: { [a.me]: 1 }, talk: { [a.me]: 1, [b.me]: 1 }, rules: { [b.me]: 1 }, settings: {}, quiet: {} })
    }
    const base = b.have()
    expect(b.take({ ...empty(), talk: file(a, 'talk').trim().split('\n') }, base)).toBe(0)
    // A third gets both computers' from either.
    const c = book()
    give(b, c)
    expect(said(c).sort()).toEqual(['a1', 'b1'])
  })

  it('a line is kept and passed on as it came, with what only a newer Chief knows', () => {
    const [a, b] = [book(), book()]
    a.write('decisions', { ...decision('d1-aaa'), someday: { more: ['x'] } })
    give(a, b)
    expect(file(b, 'decisions')).toBe(file(a, 'decisions'))
  })

  it('tell each process of the other\'s lines alone, once', () => {
    const chief = book(), devices = new Book(chief.folder, now), other = book()
    chief.write('talk', talk('mine'))
    other.write('talk', talk('theirs'))
    give(other, devices)
    expect(news(chief).map((line) => line.heard)).toEqual(['theirs'])
    expect(news(chief)).toEqual([])
    chief.write('talk', talk('mine too'))
    devices.readOn()
    expect(devices.have().talk).toEqual({ [chief.me]: 2, [other.me]: 1 })
  })

  it('a computer that has less than was thought is given it from there, never from the middle', () => {
    const [a, b] = [book(), book()]
    for (const heard of ['1', '2', '3']) a.write('talk', talk(heard))
    a.readOn()
    const thought: Have = { ...none(), talk: { [a.me]: 2 } }
    expect(b.take(a.after(thought, 1e6).lines, thought)).toBe(0)
    give(a, b)
    expect(said(b)).toEqual(['1', '2', '3'])
  })

  it('a computer that lost its own lines gets them back, and goes on after them', () => {
    const [a, b] = [book(), book()]
    a.write('talk', talk('1')); a.write('talk', talk('2'))
    give(a, b)
    writeFileSync(join(a.folder, 'talk.jsonl'), '')
    const again = new Book(a.folder, now)
    give(b, again)
    expect(news(again).map((line) => line.heard)).toEqual(['1', '2'])
    expect(again.write('talk', talk('3')).n).toBe(3)
  })

  it.each([
    ['is no line', '{"id":"d1-aaa"}'], ['is broken', '{"on":"aaaaaaaa","n":1,"w":"2026-12-29T03:00:00.000Z","id":'],
    ['has an id that is none', line({ id: '../../x', agent: 'a', options: [] })], ['has no options', line({ id: 'd1-aaa', agent: 'a' })],
    ['is two', `${line({ id: 'd1-aaa', agent: 'a', options: [] })}\n{"on":"x"}`], ['is endless', line({ id: 'd1-aaa', agent: 'a', options: ['x'.repeat(70_000)] })],
    ['names itself otherwise', line({ id: 'd1-aaa', agent: 'a', options: [] }).replace('aaaaaaaa', 'AAAAAAAA')],
  ])('nothing is taken that %s', (_what, given) => {
    const b = book()
    expect(b.take({ ...empty(), decisions: [given] }, none())).toBe(0)
    expect(existsSync(join(b.folder, 'decisions.jsonl'))).toBe(false)
  })
  function line(record: object): string { return `{"on":"aaaaaaaa","n":1,"w":"2026-12-29T03:00:00.000Z",${JSON.stringify(record).slice(1)}` }
})

describe('a long log', () => {
  it('is given in pages, each from where the last ended, and one new line costs a look at its last megabyte', () => {
    const [a, b] = [book(), book()]
    a.write('talk', talk('first'))
    const lines = Array.from({ length: 30_000 }, (_, i) => `{"on":"zzzzzzzz","n":${i + 1},"w":"2026-12-29T03:00:00.000Z","t":"t","heard":"${i} ${'x'.repeat(120)}","said":""}`)
    appendFileSync(join(a.folder, 'talk.jsonl'), `${lines.join('\n')}\n`)
    expect(give(a, b, 500_000)).toBeGreaterThan(9)
    expect(file(b, 'talk')).toBe(file(a, 'talk'))
    a.write('talk', talk('last'))
    const from = performance.now()
    const { lines: found, more } = a.after(b.have(), 1e6)
    expect([found.talk.length, more]).toEqual([1, false])
    expect(performance.now() - from).toBeLessThan(200)
  })

  it('a page is never empty for want of room, and says when there is more in another file', () => {
    const a = book()
    a.write('decisions', decision('d1-aaa')); a.write('talk', talk('one'))
    a.readOn()
    const page = a.after(none(), 10)
    expect([page.lines.decisions.length, page.lines.talk.length, page.more]).toEqual([1, 0, true])
  })
})

describe('talk', () => {
  const DAY = 86_400_000
  /** The last line of a computer, once its words are gone: Talk's own form of a talk that is over. */
  const wordless = ({ on, n, w }: Line) => `{"on":"${on}","n":${n},"w":"${w}","t":"${w}","heard":"","said":"","over":true}`

  it('goes after a month, words and all; how far each computer was had stays, so it is not given again', () => {
    const [a, b] = [book(), book()]
    a.write('talk', talk('old')); const last = a.write('talk', talk('old too')) as unknown as Line
    give(a, b)
    clock += (TALK_DAYS + 1) * DAY
    b.write('talk', talk('new'))
    const chief = new Book(b.folder, now)
    news(chief)
    b.prune()
    expect(file(b, 'talk').split('\n')[0]).toBe(wordless(last))
    expect(said(b)).toEqual(['', 'new'])
    // A process that had read it before hears nothing twice.
    expect(news(chief)).toEqual([])
    expect(chief.have()).toEqual(b.have())
    give(a, b)
    expect(said(b)).toEqual(['', 'new'])
    const before = statSync(join(b.folder, 'talk.jsonl')).ino
    b.prune()
    // With nothing past its month the file is left as it is: each process reads one that was written anew from its start.
    expect(statSync(join(b.folder, 'talk.jsonl')).ino).toBe(before)
    // What is written there after it goes on from its number.
    a.prune()
    expect(a.write('talk', talk('later'))).toMatchObject({ n: 3 })
    give(a, b)
    expect(said(b)).toEqual(['', 'new', 'later'])
  })

  it('of a computer that is no longer there stops no other from going', () => {
    const [gone, b] = [book(), book()]
    gone.write('talk', talk('from the old laptop'))
    give(gone, b)
    clock += DAY
    b.write('talk', talk('one')); b.write('talk', talk('two'))
    clock += (TALK_DAYS + 1) * DAY
    b.prune()
    expect(said(b)).toEqual(['', ''])
    clock += DAY
    b.write('talk', talk('three'))
    clock += (TALK_DAYS + 1) * DAY
    b.write('talk', talk('four'))
    b.prune()
    expect(said(b)).toEqual(['', 'four'])
  })

  it('from a computer that was off for weeks comes without its words, and what is not a month old with them', () => {
    const [a, b] = [book(), book()]
    a.write('talk', talk('SECRET')); a.write('talk', talk('SECRET too'))
    clock += (TALK_DAYS + 1) * DAY
    a.write('talk', talk('today'))
    give(a, b)
    expect(said(b)).toEqual(['', '', 'today'])
    expect(b.have()).toEqual(a.have())
  })

  it('that a crash cut goes too, and the line that has its number since stays', () => {
    const a = book()
    a.write('talk', talk('one')); a.write('talk', talk('SECRET'))
    const path = join(a.folder, 'talk.jsonl'), bytes = readFileSync(path)
    truncateSync(path, bytes.length - 12)
    clock += (TALK_DAYS + 1) * DAY
    const again = new Book(a.folder, now)
    expect(again.write('talk', talk('two')).n).toBe(2)
    again.prune()
    expect(said(again)).toEqual(['two'])
    expect(news(new Book(a.folder, now)).map(({ n, heard }) => [n, heard])).toEqual([[2, 'two']])
  })
})

describe('the page', () => {
  it('is the newest, by when it was written there', () => {
    const [a, b] = [book(), book()]
    expect(a.page()).toBeNull()
    expect(b.takePage({ w: '2026-12-29T03:00:00.000Z', text: 'from a' })).toBe(true)
    expect(b.page()).toEqual({ w: '2026-12-29T03:00:00.000Z', text: 'from a' })
    expect(b.takePage({ w: '2026-12-29T02:59:59.000Z', text: 'older' })).toBe(false)
    expect(b.takePage({ w: '2026-12-29T03:00:00.000Z', text: 'the same' })).toBe(false)
    b.writePage('mine')
    expect(b.page()!.text).toBe('mine')
    expect(b.page()!.w > '2026-12-29T03:00:00.000Z').toBe(true)
  })
})

describe('forget', () => {
  /** All that is in the folder, but the marks and the locks. */
  const left = (at: string) => readdirSync(at, { recursive: true }).map(String).filter((name) => !/^book\.json$|\.lock$/.test(name)).sort()
  const put = (at: string, name: string) => { mkdirSync(dirname(join(at, name)), { recursive: true }); writeFileSync(join(at, name), 'SECRET') }

  // Written before a kind was added: its `have` names none of that kind, which counts as none forgotten.
  it('read by a version with a kind more than the one that wrote it, takes that kind as nothing forgotten', () => {
    const [a, b] = [book(), book()]
    expect(a.forget()).toBe(true)
    const kept = JSON.parse(readFileSync(join(a.folder, 'book.json'), 'utf8')) as { forgot: { have: Record<string, unknown> } }
    delete kept.forgot.have.quiet
    writeFileSync(join(a.folder, 'book.json'), JSON.stringify(kept))
    clock += 1_000
    b.write('quiet', { q: 1, is: true, by: 'hold' })
    const again = new Book(a.folder, now)
    give(b, again)
    again.write('quiet', { q: 2, is: false, by: 'hold' })
    expect(file(again, 'quiet').trim().split('\n').map((line) => (JSON.parse(line) as { q: number }).q)).toEqual([1, 2])
  })

  it('leaves nothing that was there, whoever wrote it, and takes none of it back', () => {
    const [a, b] = [book(), book()]
    a.write('decisions', decision('d1-aaa', { question: 'SECRET' })); a.write('talk', talk('SECRET')); a.write('rules', { rule: 'SECRET' }); a.writePage('SECRET')
    for (const name of ['events/m1/x.jsonl', 'claude/talk/projects/y.jsonl', 'steps/2026-12-29.jsonl', 'marks.jsonl', 'state.json', 'rules.md', '.decisions.jsonl.123.tmp']) put(a.folder, name)
    appendFileSync(join(a.folder, 'decisions.jsonl'), '{"id":"d9","question":"SECRET","from":"before lines had marks"}\n')
    give(a, b)
    expect(a.forget()).toBe(true)
    expect(left(a.folder)).toEqual([])
    const again = new Book(a.folder, now)
    expect(again.me).not.toBe(a.me)
    give(b, again)
    expect(again.takePage({ w: new Date(clock).toISOString(), text: 'SECRET' })).toBe(false)
    expect(left(a.folder)).toEqual([])
    clock += 1_000
    b.write('talk', talk('after it'))
    give(b, again)
    expect(said(again)).toEqual(['after it'])
  })

  it('counts what was there, so a computer whose clock is an hour ahead does not bring it back', () => {
    const [a, ahead] = [book(), new Book(folder(), () => clock + 3_600_000)]
    ahead.write('talk', talk('SECRET'))
    give(ahead, a)
    a.forget()
    ahead.write('talk', talk('after it'))
    const again = new Book(a.folder, now)
    give(ahead, again)
    expect(said(again)).toEqual(['after it'])
    // Said again right after, it is still counted.
    again.forget()
    const third = new Book(a.folder, now)
    give(ahead, third)
    expect(left(a.folder)).toEqual([])
  })

  it('leaves what was written after it, on a computer that hears of it later, and is done there once', () => {
    const [a, late] = [book(), book()]
    late.write('talk', talk('SECRET')); put(late.folder, 'events/m1/x.jsonl')
    clock += 1_000
    a.forget()
    clock += 1_000
    late.write('talk', talk('said since'))
    expect(late.forget(a.forgot)).toBe(true)
    expect(left(late.folder)).toEqual(['talk.jsonl'])
    const again = new Book(late.folder, now)
    expect(again.forget(a.forgot)).toBe(false)
    expect(said(again)).toEqual(['said since'])
    expect(again.write('talk', talk('and this')).n).toBe(1)
  })

  it('takes what went on after it about something from before, on a computer that was off', () => {
    const [a, late] = [book(), book()]
    late.write('decisions', decision('d1-old', { question: 'SECRET' })); late.write('rules', { rule: 'SECRET', kept: true }); late.write('rules', { rule: 'Speak slowly.', kept: true })
    clock += 1_000
    a.forget()
    clock += 1_000
    // They answered it there, dropped a rule, and Chief looked back at what they had typed the week before.
    late.write('decisions', decision('d1-old', { question: 'SECRET', call: 0, how: 'said' })); late.write('rules', { rule: 'secret', kept: false })
    late.write('decisions', decision('dpast', { t: '2026-12-22T03:00:00.000Z', question: 'SECRET', imported: true }))
    late.write('decisions', decision('d2-new')); late.write('rules', { rule: 'Speak slowly.', kept: true })
    expect(late.forget(a.forgot)).toBe(true)
    for (const kind of ['decisions', 'rules']) expect(file(late, kind)).not.toMatch(/secret/i)
    expect(news(new Book(late.folder, now)).map(({ id, rule }) => id ?? rule)).toEqual(['d2-new', 'Speak slowly.'])
  })

  it('takes nothing that a computer of before looked back at, from before it', () => {
    const [a, other] = [book(), book()]
    a.forget()
    clock += 1_000
    other.write('decisions', decision('dpast', { t: '2026-12-22T03:00:00.000Z', question: 'SECRET', imported: true })); other.write('decisions', decision('d2-new'))
    const again = new Book(a.folder, now)
    give(other, again)
    expect(news(new Book(a.folder, now)).map(({ id }) => id)).toEqual(['d2-new'])
  })

  it('that broke off is finished as the folder is next opened, and until it is nothing there is read', () => {
    const a = book()
    a.write('talk', talk('SECRET')); put(a.folder, 'events/m1/x.jsonl')
    if (process.platform !== 'win32') {
      chmodSync(join(a.folder, 'events', 'm1'), 0o500)
      expect(() => a.forget()).toThrow()
      expect(() => new Book(a.folder, now)).toThrow()
      chmodSync(join(a.folder, 'events', 'm1'), 0o700)
    } else writeFileSync(join(a.folder, 'book.json'), JSON.stringify({ me: a.me, forgot: { w: new Date(clock).toISOString(), have: none(), told: [] }, isHalf: true }))
    const again = new Book(a.folder, now)
    expect(left(a.folder)).toEqual([])
    expect(news(again)).toEqual([])
    again.write('talk', talk('new'))
    expect(said(new Book(a.folder, now))).toEqual(['new'])
  })

  it('takes what is written after it on a computer whose clock is behind', () => {
    const a = book(), b = book()
    a.forget()
    const forgot = book(a.folder).forgot!
    clock -= 5 * 60_000
    b.forget(forgot)
    const late = book(b.folder), first = book(a.folder)
    late.write('decisions', decision('d1-abc', { how: 'said' }))
    give(late, first)
    expect(news(book(a.folder)).map(({ id }) => id)).toEqual(['d1-abc'])
  })

  it('knows which computers have done the same, and only where it was said', () => {
    const [a, b] = [book(), book()]
    a.told('mini')
    expect(a.forgot).toBeUndefined()
    a.forget()
    const again = new Book(a.folder, now)
    again.told('mini'); again.told('mini'); again.told('laptop')
    expect(new Book(a.folder, now).forgot?.told).toEqual(['mini', 'laptop'])
    b.forget(again.forgot)
    new Book(b.folder, now).told('mini')
    expect(new Book(b.folder, now).forgot).toEqual({ w: again.forgot!.w, have: again.forgot!.have })
  })

  it('waits for whoever has the folder', async () => {
    const at = folder(), did: string[] = []
    let end = (): void => {}
    const running = holding(at, () => new Promise<void>((done) => { end = () => { did.push('Chief ended'); done() } }), 0)
    await expect(holding(at, () => {}, 0)).rejects.toBeInstanceOf(FileLockBusy)
    const deleting = holding(at, () => { did.push('deleted') }, 5_000)
    end()
    await Promise.all([running, deleting])
    expect(did).toEqual(['Chief ended', 'deleted'])
  })
})

describe('a Chief that was killed, as each is on Windows when Harness ends', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  /** Windows' own mark of when a process began. */
  const began = (ms: number) => `w:${BigInt(Math.round(ms) + 11_644_473_600_000) * 10_000n}`
  afterEach(() => { Object.defineProperty(process, 'platform', platform); setProcessTableSource(null); vi.unstubAllEnvs() })
  /** A folder whose lock names this very process, which is alive, and was made a minute ago. */
  function left(at: number): string {
    const made = folder(), since = Date.now() - 60_000
    mkdirSync(made, { recursive: true, mode: 0o700 })
    writeFileSync(join(made, 'run.lock'), JSON.stringify({ pid: process.pid, since }))
    setProcessTableSource(async () => [{ pid: process.pid, parentPid: 1, executable: 'node.exe', args: '', startMarker: began(since + at) }])
    vi.stubEnv('ADAPTER_DATA_DIR', root)
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    return made
  }

  it('holds the folder no longer once its pid is another program\'s', async () => {
    expect(await holding(left(30_000), () => 'ran', 0)).toBe('ran')
  })
  it('holds it for as long as it is alive', async () => {
    await expect(holding(left(-5_000), () => 'ran', 0)).rejects.toBeInstanceOf(FileLockBusy)
  })
})

it('two processes that open a new folder at once agree on its letters', () => {
  const at = folder(), [one, two] = [new Book(at, now), new Book(at, now)]
  expect(one.me).toBe(two.me)
  expect(one.me).toMatch(/^[a-z0-9]{8}$/)
  expect([one.write('talk', talk('x')), new Book(at, now).write('talk', talk('y'))].map(({ n }) => n)).toEqual([1, 2])
})
