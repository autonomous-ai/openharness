// Chief's files as every computer has them: two copies that join, whoever writes and whatever cuts in.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book, KINDS, none, TALK_DAYS, writtenAt, type Have } from './book.js'

const root = mkdtempSync(join(tmpdir(), 'chief-book-'))
let folders = 0, clock: number
const now = () => clock
const folder = () => join(root, `f${++folders}`)
const book = (at = folder()) => new Book(at, now)
beforeEach(() => { clock = Date.parse('2026-12-29T03:00:00.000Z') })
afterEach(() => { for (let i = 1; i <= folders; i++) rmSync(join(root, `f${i}`), { recursive: true, force: true }) })

const decision = (id: string, more: object = {}) => ({ id, t: '2026-12-29T03:00:00.000Z', agent: 'a', options: ['Yes', 'No'], question: 'Tonight?', ...more })
const talk = (heard: string) => ({ t: new Date(clock).toISOString(), heard, said: 'ok' })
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
    expect(a.news()).toEqual([])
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
    expect(new Book(a.folder, now).news().map(({ line }) => line.heard)).toEqual(['one', 'two'])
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
      expect(one.have()).toEqual({ decisions: { [a.me]: 1 }, talk: { [a.me]: 1, [b.me]: 1 }, rules: { [b.me]: 1 } })
    }
    const base = b.have()
    expect(b.take({ decisions: [], talk: file(a, 'talk').trim().split('\n'), rules: [] }, base)).toBe(0)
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
    expect(chief.news().map(({ kind, line }) => [kind, line.heard])).toEqual([['talk', 'theirs']])
    expect(chief.news()).toEqual([])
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
    expect(again.news().map(({ line }) => line.heard)).toEqual(['1', '2'])
    expect(again.write('talk', talk('3')).n).toBe(3)
  })

  it.each([
    ['is no line', '{"id":"d1-aaa"}'], ['is broken', '{"on":"aaaaaaaa","n":1,"w":"2026-12-29T03:00:00.000Z","id":'],
    ['has an id that is none', line({ id: '../../x', agent: 'a', options: [] })], ['has no options', line({ id: 'd1-aaa', agent: 'a' })],
    ['is two', `${line({ id: 'd1-aaa', agent: 'a', options: [] })}\n{"on":"x"}`], ['is endless', line({ id: 'd1-aaa', agent: 'a', options: ['x'.repeat(70_000)] })],
    ['names itself otherwise', line({ id: 'd1-aaa', agent: 'a', options: [] }).replace('aaaaaaaa', 'AAAAAAAA')],
  ])('nothing is taken that %s', (_what, given) => {
    const b = book()
    expect(b.take({ decisions: [given], talk: [], rules: [] }, none())).toBe(0)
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
  it('goes after a month, but for the last of each computer, so it is not given again', () => {
    const [a, b] = [book(), book()]
    a.write('talk', talk('old')); a.write('talk', talk('old too'))
    give(a, b)
    clock += (TALK_DAYS + 1) * 86_400_000
    b.write('talk', talk('new'))
    const chief = new Book(b.folder, now)
    chief.news()
    b.prune()
    expect(said(b)).toEqual(['old too', 'new'])
    // A process that had read it before hears nothing twice.
    expect(chief.news()).toEqual([])
    expect(chief.have()).toEqual(b.have())
    give(a, b)
    expect(said(b)).toEqual(['old too', 'new'])
    b.prune()
    expect(said(b)).toEqual(['old too', 'new'])
  })
})

describe('what was there before', () => {
  it('gets its marks once, in its order, and its ids their letters', () => {
    const at = folder()
    const b = new Book(at, now)
    writeFileSync(join(at, 'decisions.jsonl'), `${[decision('d1'), decision('d2'), { ...decision('d1'), how: 'said', called: '2026-12-29T04:00:00.000Z' }, { ...decision('d1'), how: 'said', called: '2026-12-29T04:00:00.000Z', outcome: 'done' }].map((d) => JSON.stringify(d)).join('\n')}\n{"id":"d3","t`)
    writeFileSync(join(at, 'talk.jsonl'), `${JSON.stringify({ ...talk('yes'), table: 'd1' })}\n`)
    b.adopt()
    const x = b.me.slice(0, 3)
    const lines = b.news().map(({ line }) => line)
    expect(lines.map(({ on, n, w, id, table }) => [on === b.me, n, w, id ?? table])).toEqual([
      [true, 1, '2026-12-29T03:00:00.000Z', `d1-${x}`], [true, 2, '2026-12-29T03:00:00.000Z', `d2-${x}`],
      [true, 3, '2026-12-29T04:00:00.000Z', `d1-${x}`], [true, 4, '2026-12-29T04:00:00.001Z', `d1-${x}`], [true, 1, '2026-12-29T03:00:00.000Z', `d1-${x}`]])
    const before = file(b, 'decisions')
    new Book(at, now).adopt()
    expect(file(b, 'decisions')).toBe(before)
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
  it('leaves nothing from before it, on each computer it comes to, and takes none of it back', () => {
    const [a, b, c] = [book(), book(), book()]
    a.write('decisions', decision('d1-aaa', { question: 'SECRET' })); a.write('talk', talk('SECRET')); a.writePage('SECRET')
    give(a, b); give(a, c)
    clock += 1_000
    expect(a.forget()).toBe(true)
    expect(a.isOver).toBe(true)
    const { forgot } = a
    clock += 1_000
    b.write('talk', talk('said since'))
    expect(b.forget(forgot)).toBe(true)
    expect(b.forget(forgot)).toBe(false)
    expect(said(b)).toEqual(['said since'])
    const [a2, b2] = [new Book(a.folder, now), new Book(b.folder, now)]
    expect([a2.isOver, b2.isOver, a2.forgot]).toEqual([false, false, forgot])
    // One that has not heard of it yet gives what it has: none of it is taken.
    give(c, a2); give(b2, a2)
    expect(a2.takePage({ w: new Date(clock - 5_000).toISOString(), text: 'SECRET' })).toBe(false)
    expect(said(a2)).toEqual(['said since'])
    for (const one of [a2, b2]) for (const kind of KINDS) expect(existsSync(join(one.folder, `${kind}.jsonl`)) ? file(one, kind) : '').not.toContain('SECRET')
  })
})

it('two processes that open a new folder at once agree on its letters', () => {
  const at = folder(), [one, two] = [new Book(at, now), new Book(at, now)]
  expect(one.me).toBe(two.me)
  expect(one.me).toMatch(/^[a-z0-9]{8}$/)
  expect([one.write('talk', talk('x')), new Book(at, now).write('talk', talk('y'))].map(({ n }) => n)).toEqual([1, 2])
})
