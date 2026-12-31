import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isFileName, Kept, KEPT_BYTES, KEPT_DAYS, shared, type KeptLine } from './kept.js'

/** Every look at the disk and every change of it, by its name; and the files that another program holds, as a scanner on
 *  Windows does. */
const looks = vi.hoisted((): string[] => [])
const held = vi.hoisted(() => new Set<string>())
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>(), names = ['openSync', 'mkdirSync', 'appendFileSync'] as const
  const counted = Object.fromEntries(names.map((name) => [name, (...args: unknown[]) => {
    looks.push(`${name} ${String(args[0])}`)
    if (held.has(String(args[0]))) throw Object.assign(new Error('held'), { code: 'EBUSY' })
    return (real[name] as (...args: unknown[]) => unknown)(...args)
  }]))
  return { ...real, ...counted, default: { ...real, ...counted } }
})

const DAY = 86_400_000
const NOW = Date.parse('2026-12-29T09:00:00.000Z')
let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-kept-')); held.clear() })
afterEach(() => { rmSync(folder, { recursive: true, force: true }) })

const line = (text: string, at = NOW, more: Partial<KeptLine> = {}): Omit<KeptLine, 'n'> => ({ at: new Date(at).toISOString(), from: 'agent', text, ...more })
const texts = (kept: Kept, options = {}): string[] => kept.read('m', 'a', { limit: 1_000, ...options }).map(({ n, text }) => `${n} ${text}`)

describe('an agent\'s file', () => {
  it('numbers its messages from one, on through a restart', () => {
    const kept = new Kept(folder)
    expect(kept.append('m', 'a', [line('one'), line('two')]).map(({ n }) => n)).toEqual([1, 2])
    expect(new Kept(folder).append('m', 'a', [line('three')])[0].n).toBe(3)
    expect(texts(kept)).toEqual(['1 one', '2 two', '3 three'])
  })

  it.skipIf(process.platform === 'win32')('is 0600 in folders of 0700', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('one')])
    expect([kept.folder, join(kept.folder, 'm')].map((path) => statSync(path).mode & 0o777)).toEqual([0o700, 0o700])
    expect(statSync(kept.path('m', 'a')).mode & 0o777).toBe(0o600)
  })

  it('loses a line a crash cut, and none of the numbers that were told', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('one'), line('đã xong 😀')])
    const whole = readFileSync(kept.path('m', 'a'))
    for (const cut of [1, 3, 20]) {
      writeFileSync(kept.path('m', 'a'), whole)
      appendFileSync(kept.path('m', 'a'), Buffer.from(JSON.stringify({ n: 3, ...line('cut đây') })).subarray(0, cut * 5))
      const next = new Kept(folder)
      expect(next.append('m', 'a', [line('three')])[0].n).toBe(3)
      expect(texts(next)).toEqual(['1 one', '2 đã xong 😀', '3 three'])
    }
    writeFileSync(kept.path('m', 'a'), '{"n":1,"at"')
    expect(new Kept(folder).last('m', 'a')).toBe(0)
  })

  it('goes on past the number state.json has, when its lines went with their age', () => {
    expect(new Kept(folder).append('m', 'a', [line('back')], 412)[0].n).toBe(413)
  })

  it('is read from its end, around a number, or on from one, over many blocks', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', Array.from({ length: 3_000 }, (_, i) => line(`message ${i + 1} ${'á'.repeat(i % 90)}`)))
    const numbers = (options: object): number[] => kept.read('m', 'a', options).map(({ n }) => n)
    expect(numbers({ limit: 3 })).toEqual([2998, 2999, 3000])
    expect(numbers({})).toHaveLength(50)
    expect(numbers({ before: 100, limit: 2 })).toEqual([98, 99])
    expect(numbers({ after: 10, limit: 3 })).toEqual([11, 12, 13])
    expect(numbers({ after: 2998 })).toEqual([2999, 3000])
    expect(numbers({ after: 3000 })).toEqual([])
    expect(kept.read('m', 'nobody')).toEqual([])
    expect(kept.read('m', 'a', { before: 91, limit: 1 })[0].text).toBe(`message 90 ${'á'.repeat(89)}`)
  })

  it('is read for what one of them wrote alone, however much stands between', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', Array.from({ length: 900 }, (_, i) => line(`message ${i + 1}, "from":"person"`, NOW, { from: i % 300 === 5 ? 'person' : 'agent' })))
    expect(kept.read('m', 'a', { by: 'person' }).map(({ n }) => n)).toEqual([6, 306, 606])
    expect(kept.read('m', 'a', { by: 'person', before: 606, limit: 1 }).map(({ n }) => n)).toEqual([306])
  })

  it('tells the others a message alone', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('x', NOW, { aside: true, program: true, cut: true, from: 'other' })])
    // That it answers nothing goes with it: no decision closes on it (types.ts `program`).
    expect(kept.read('m', 'a')).toEqual([{ n: 1, at: new Date(NOW).toISOString(), from: 'other', text: 'x', cut: true, program: true }])
  })

  it('keeps how far its conversation was read in the message\'s line, and tells nobody', () => {
    const kept = new Kept(folder), p = { s: 'talk', w: { f: 'file', at: 90 }, i: 1, k: 12 }
    kept.append('m', 'a', [line('x', NOW, { p })])
    expect(kept.find('m', 'a', () => true)).toEqual({ n: 1, ...line('x', NOW, { p }) })
    expect(kept.read('m', 'a')).toEqual([{ n: 1, ...line('x') }])
    expect(shared(kept.find('m', 'a', () => true)!)).toEqual({ n: 1, ...line('x') })
  })

  it('says of a question that it was read off the screen, as its history may have it once more', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('Which roof?', NOW, { aside: true }), line('Which roof?', NOW)])
    expect(kept.read('m', 'a').map(({ onScreen }) => onScreen)).toEqual([true, undefined])
  })

  it('takes the day before the first turn in front, numbered up to it', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('now')], 10_000)
    expect(kept.prepend('m', 'a', [line('one'), line('two')]).map(({ n }) => n)).toEqual([9_999, 10_000])
    expect(texts(new Kept(folder))).toEqual(['9999 one', '10000 two', '10001 now'])
    expect(kept.append('m', 'a', [line('next')])[0].n).toBe(10_002)
  })

  it('writes anew whose a line was, once that is known, and nothing else of it', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('one', NOW, { from: 'person' }), line('two', NOW, { aside: true })])
    kept.amend('m', 'a', (one) => (one.from === 'person' ? { ...one, from: 'other', program: true } : one))
    expect(kept.findAll('m', 'a', () => true, '', 9)).toEqual([{ n: 2, ...line('two', NOW, { aside: true }) }, { n: 1, ...line('one', NOW, { from: 'other', program: true }) }])
    expect(kept.append('m', 'a', [line('three')])[0].n).toBe(3)
  })

  it('is gone through only as far back as one wants', () => {
    const kept = new Kept(folder), DAY = 86_400_000
    kept.append('m', 'a', [line('old', NOW - 3 * DAY), line('late', NOW - DAY), line('new', NOW)])
    expect(kept.findAll('m', 'a', () => true, '', 9, new Date(NOW - 2 * DAY).toISOString()).map(({ text }) => text)).toEqual(['new', 'late'])
    // What an agent was told long before that was written stands between the new ones.
    kept.append('m', 'a', [line('told', NOW - 3 * DAY, { aside: true }), line('newest', NOW)])
    expect(kept.findAll('m', 'a', () => true, '', 9, new Date(NOW - 2 * DAY).toISOString(), true).map(({ text }) => text)).toEqual(['newest', 'new', 'late'])
    expect(kept.findAll('m', 'a', () => true, '', 9, new Date(NOW - 2 * DAY).toISOString()).map(({ text }) => text)).toEqual(['newest'])
  })

  it('takes no more in front than there are numbers for', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('now')], 2)
    expect(kept.prepend('m', 'a', [line('a'), line('b'), line('c')]).map(({ n, text }) => `${n}${text}`)).toEqual(['1b', '2c'])
    expect(kept.prepend('m', 'a', [line('z')])).toEqual([])
    // Nor one that was another message's before it went with its age.
    kept.append('m', 'b', [line('now')], 412 + 3)
    expect(kept.prepend('m', 'b', Array.from({ length: 9 }, () => line('x')), 412).map(({ n }) => n)).toEqual([413, 414, 415])
    expect(kept.prepend('m', 'nobody', [line('z')])).toEqual([])
  })
})

it('says the highest number of every computer\'s agents, and cuts nothing off another\'s file', () => {
  const kept = new Kept(folder)
  expect(kept.highest()).toBe(0)
  kept.append('m', 'a', [line('one')], 40)
  kept.append('other', 'b', [line('one'), line('two')], 90)
  kept.append('m', 'c', [line('one')], 7)
  // Another process is writing it now.
  appendFileSync(kept.path('other', 'b'), '{"n":93,"at"')
  const before = readFileSync(kept.path('other', 'b'), 'utf8')
  expect(new Kept(folder).highest()).toBe(92)
  expect(readFileSync(kept.path('other', 'b'), 'utf8')).toBe(before)
})

describe('what is taken out', () => {
  it('is what is over 30 days old, with the numbers of the rest as they were', async () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('old', NOW - 40 * DAY), line('older than a month', NOW - (KEPT_DAYS + 1) * DAY), line('kept', NOW - 29 * DAY), line('new')])
    kept.append('m', 'b', [line('old', NOW - 31 * DAY)])
    await kept.prune(NOW)
    expect(texts(kept)).toEqual(['3 kept', '4 new'])
    expect(existsSync(kept.path('m', 'b'))).toBe(false)
    // Its numbers go on all the same.
    expect(kept.append('m', 'b', [line('back')])[0].n).toBe(2)
    expect(kept.append('m', 'a', [line('next')])[0].n).toBe(5)
    if (process.platform !== 'win32') expect(statSync(kept.path('m', 'a')).mode & 0o777).toBe(0o600)
  })

  it('is nothing for a clock that is a year ahead, until something was said then', async () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('last week', NOW - 7 * DAY), line('today')])
    kept.append('m', 'b', [line('a month ago', NOW - 29 * DAY)])
    await kept.prune(NOW + 365 * DAY)
    expect([texts(kept), kept.read('m', 'b')]).toMatchObject([['1 last week', '2 today'], [{ text: 'a month ago' }]])
    kept.append('m', 'a', [line('a year later', NOW + 365 * DAY)])
    await kept.prune(NOW + 365 * DAY)
    expect(texts(kept)).toEqual(['3 a year later'])
  })

  it('is of one computer alone where another process has the others\' files', async () => {
    const kept = new Kept(folder)
    for (const machine of ['m', 'other']) kept.append(machine, 'a', [line('old', NOW - 40 * DAY), line('new')])
    await kept.prune(NOW, KEPT_BYTES, 'm')
    expect(['m', 'other'].map((machine) => kept.read(machine, 'a').map(({ text }) => text))).toEqual([['new'], ['old', 'new']])
  })

  it('goes on past an agent that is deleted meanwhile', async () => {
    const kept = new Kept(folder)
    for (const agent of ['a', 'b', 'c']) kept.append('m', agent, [line('old', NOW - 40 * DAY), line('new')])
    const pruning = kept.prune(NOW)
    kept.forget('m', 'b')
    await pruning
    expect(['a', 'b', 'c'].map((agent) => kept.read('m', agent).map(({ text }) => text))).toEqual([['new'], [], ['new']])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is taken out of the others where one file cannot be read, and the failure is told', async () => {
    const kept = new Kept(folder)
    for (const agent of ['a', 'b', 'c']) kept.append('m', agent, [line('old', NOW - 40 * DAY), line('new')])
    chmodSync(kept.path('m', 'b'), 0)
    await expect(kept.prune(NOW)).rejects.toThrow('EACCES')
    chmodSync(kept.path('m', 'b'), 0o600)
    expect(['a', 'b', 'c'].map((agent) => kept.read('m', agent).map(({ text }) => text))).toEqual([['new'], ['old', 'new'], ['new']])
  })

  it('is the oldest first when there is too much', async () => {
    const kept = new Kept(folder)
    for (const agent of ['a', 'b']) kept.append('m', agent, Array.from({ length: 20 }, (_, i) => line(`${i} ${'x'.repeat(200)}`, NOW - (20 - i) * DAY)))
    const all = kept.files().reduce((sum, { size }) => sum + size, 0)
    await kept.prune(NOW, all)
    expect(kept.read('m', 'a', { limit: 100 })).toHaveLength(20)
    await kept.prune(NOW, all / 2)
    expect(kept.files().reduce((sum, { size }) => sum + size, 0)).toBeLessThanOrEqual(all / 2)
    const left = kept.read('m', 'a', { limit: 100 })
    expect(left.length).toBeGreaterThan(7)
    expect(left.at(-1)!.n).toBe(20)
    expect(kept.read('m', 'b', { limit: 100 })).toHaveLength(left.length)
  })

  it('is all of an agent that was deleted', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('one')])
    kept.forget('m', 'a')
    kept.forget('m', 'a')
    expect(existsSync(kept.path('m', 'a'))).toBe(false)
  })
})

it('looks after a computer\'s folder once, and makes it again where it is gone', () => {
  const kept = new Kept(folder), its = join(kept.folder, 'm')
  looks.length = 0
  for (const text of ['one', 'two', 'three']) { kept.append('m', 'a', [line(text)]); kept.append('m', 'b', [line(text)]) }
  expect(looks.filter((look) => look === `mkdirSync ${its}`)).toHaveLength(1)
  expect(looks.filter((look) => look === `openSync ${its}`).length).toBeLessThanOrEqual(1)
  rmSync(its, { recursive: true })
  expect(kept.append('m', 'a', [line('four')])).toMatchObject([{ n: 4 }])
  expect(texts(kept)).toEqual(['4 four'])
})

it.skipIf(process.platform === 'win32')('writes nothing into a computer\'s folder that others can write to', () => {
  const kept = new Kept(folder), its = join(kept.folder, 'm')
  mkdirSync(its)
  chmodSync(its, 0o777)
  expect(() => kept.append('m', 'a', [line('one')])).toThrow('writable')
  expect(existsSync(kept.path('m', 'a'))).toBe(false)
})

it('makes nothing again of a folder the person had forgotten', () => {
  const kept = new Kept(folder)
  kept.append('m', 'a', [line('one')])
  rmSync(folder, { recursive: true })
  expect(() => kept.append('m', 'a', [line('two')])).toThrow('ENOENT')
  expect(() => kept.append('m2', 'b', [line('two')])).toThrow('ENOENT')
  expect(existsSync(folder)).toBe(false)
})

it('takes no id for a file\'s name that could be another path', () => {
  for (const id of ['a1b2', 'cloud_1-2']) expect(isFileName(id)).toBe(true)
  for (const id of ['', '..', '../a', 'a/b', 'a\\b', 'a.b', 'a b', 'x'.repeat(129)]) expect(isFileName(id)).toBe(false)
})

describe('for another computer', () => {
  it('writes what came with the numbers it came with, and nothing twice', () => {
    const kept = new Kept(folder)
    const came = [9_000, 9_004, 9_010].map((n) => ({ n, ...line(`m${n}`) }))
    expect(kept.take('m', 'a', came.slice(0, 2))).toMatchObject({ fresh: 2 })
    expect(kept.take('m', 'a', came)).toMatchObject({ fresh: 1 })
    expect(kept.take('m', 'a', came)).toMatchObject({ fresh: 0 })
    // Nor by the next process, which finds a line that a crash cut.
    appendFileSync(kept.path('m', 'a'), '{"n":9011,"at"')
    expect(new Kept(folder).take('m', 'a', [...came, { n: 9_011, ...line('m9011') }])).toMatchObject({ fresh: 1 })
    expect(texts(kept)).toEqual(['9000 m9000', '9004 m9004', '9010 m9010', '9011 m9011'])
  })

  it('finds each agent\'s newest number as its file grows, and leaves a line alone that is still being written', () => {
    const kept = new Kept(folder), writer = new Kept(folder)
    expect(kept.newest('m')).toEqual(new Map())
    writer.append('m', 'a', [line('one'), line('đã xong 😀'.repeat(9_000))], 100)
    writer.append('m', 'b', [line('two')], 200)
    writer.append('other', 'c', [line('three')], 300)
    expect(kept.newest('m')).toEqual(new Map([['a', { n: 102, at: line('').at }], ['b', { n: 201, at: line('').at }]]))
    // Whole but for its end: another process is at it, or a crash cut it, and then its number goes to other words.
    const half = JSON.stringify({ n: 103, ...line('half') })
    appendFileSync(kept.path('m', 'a'), half)
    expect(kept.newest('m').get('a')!.n).toBe(102)
    expect([...kept.marks('m', 'a')].map(({ n }) => n)).toEqual([102, 101])
    expect(readFileSync(kept.path('m', 'a'), 'utf8').endsWith(half)).toBe(true)
    appendFileSync(kept.path('m', 'a'), '\n')
    expect(kept.newest('m').get('a')!.n).toBe(103)
    writer.forget('m', 'b')
    expect([...kept.newest('m').keys()]).toEqual(['a'])
    appendFileSync(kept.path('m', 'new'), '{"n":1')
    expect(kept.newest('m').get('new')!.n).toBe(0)
  })

  it('gives the lines by where they stand, over many blocks', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', Array.from({ length: 3_000 }, (_, i) => line(`message ${i + 1} ${'á'.repeat(i % 90)}`, NOW + i, { cut: true })))
    const marks = [...kept.marks('m', 'a')]
    expect(marks).toHaveLength(3_000)
    expect(marks[0]).toMatchObject({ n: 3_000, at: new Date(NOW + 2_999).toISOString() })
    const some = [marks[2_989]!, marks[1_500]!, marks[0]!]
    expect(some.map(({ n }) => n)).toEqual([11, 1_500, 3_000])
    expect(kept.lines('m', 'a', some)).toEqual([11, 1_500, 3_000].map((n) => ({ n, ...line(`message ${n} ${'á'.repeat((n - 1) % 90)}`, NOW + n - 1, { cut: true }) })))
    expect([...kept.marks('m', 'nobody')]).toEqual([])
  })

  it('finds a line that is not written as usual, and leaves out what is none', () => {
    const kept = new Kept(folder), at = new Date(NOW).toISOString()
    kept.append('m', 'a', [line('one')])
    appendFileSync(kept.path('m', 'a'), `not a line\n\n{"at":"${at}","n":2,"from":"agent","text":"two"}\n`)
    expect([...kept.marks('m', 'a')].map(({ n, at }) => [n, at])).toEqual([[2, at], [1, at]])
    expect(kept.newest('m').get('a')!.n).toBe(2)
    // One that a disk broke after its start would hold up all that comes after it.
    appendFileSync(kept.path('m', 'a'), `{"n":3,"at":"${at}","from\n`)
    kept.take('m', 'a', [{ n: 4, ...line('four') }])
    expect(kept.lines('m', 'a', [...kept.marks('m', 'a')].reverse()).map(({ n }) => n)).toEqual([1, 2, 4])
  })

  it('gives no other line where the file was written anew meanwhile', async () => {
    const kept = new Kept(folder), writer = new Kept(folder)
    writer.append('m', 'a', [line('old', NOW - 40 * DAY), line('one'), line('two')])
    const marks = [...kept.marks('m', 'a')]
    await writer.prune(NOW)
    expect(() => kept.lines('m', 'a', marks.slice(0, 2))).toThrow('MOVED')
    expect(kept.lines('m', 'a', [...kept.marks('m', 'a')]).map(({ text }) => text)).toEqual(['two', 'one'])
  })

  it('has them on the disk when it says so, and one that is gone needs none', async () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('one')])
    await kept.keep('m', ['a', 'nobody'])
    expect(texts(kept)).toEqual(['1 one'])
  })

  it('goes on where one file cannot be read, and tells whose', () => {
    const kept = new Kept(folder), failed: string[] = []
    kept.append('m', 'a', [line('one')])
    kept.append('m', 'bad', [line('two')])
    held.add(kept.path('m', 'bad'))
    expect([...kept.newest('m', (agent, error) => { failed.push(`${agent} ${(error as NodeJS.ErrnoException).code}`) }).keys()]).toEqual(['a'])
    expect(failed).toEqual(['bad EBUSY'])
    expect(() => kept.newest('m')).toThrow('held')
  })

  it('takes out what was said until a time, and the file with its last line', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('one'), line('two', NOW + 1), line('three', NOW + 2)])
    kept.dropUntil('m', 'a', new Date(NOW - 1).toISOString())
    expect(texts(kept)).toEqual(['1 one', '2 two', '3 three'])
    kept.dropUntil('m', 'a', new Date(NOW + 1).toISOString())
    expect(texts(kept)).toEqual(['3 three'])
    kept.append('m', 'a', [line('four', NOW + 3)])
    expect(texts(kept)).toEqual(['3 three', '4 four'])
    kept.dropUntil('m', 'a', new Date(NOW + 3).toISOString())
    expect(kept.files()).toEqual([])
  })
})

describe('lines that were not the person\'s', () => {
  const person = (text: string, more: Partial<KeptLine> = {}): Omit<KeptLine, 'n'> => line(text, NOW, { from: 'person', ...more })
  const theirs = (kept: Kept): string[] => kept.read('m', 'a').map(({ n, from, program }) => `${n} ${from}${program ? ', a program' : ''}`)

  it('are put right with the one that tells of them, whole, and nothing is written anew where they are', () => {
    const kept = new Kept(folder), long = 'Look at the shed and its doors. '.repeat(20)
    kept.append('m', 'a', [person(long, { p: { s: 'x', w: { f: 'y', at: 7 }, i: 1 } }), person('two'), line('three'), person('four')])
    expect(kept.add('m', 'a', [line('five', NOW, { b: [1, 3] }), line('six', NOW, { b: [4, 99] })])).toMatchObject({ lines: [{ n: 5 }, { n: 6 }], tookBack: [1, 4] })
    expect(theirs(kept)).toEqual(['1 other, a program', '2 person', '3 agent', '4 other, a program', '5 agent', '6 agent'])
    expect(kept.read('m', 'a')[0]).toMatchObject({ text: long })
    expect(readFileSync(kept.path('m', 'a'), 'utf8')).toMatch(/^\{"n":1,"at":"[^"]+","from":"other",.*"p":\{"s":"x"/)
    const { ino } = statSync(kept.path('m', 'a'))
    expect(kept.add('m', 'a', [line('seven', NOW, { b: [1, 3, 4, 99] })])).toMatchObject({ lines: [{ n: 7 }], tookBack: [] })
    expect(kept.add('m', 'new', [line('one', NOW, { b: [1] })])).toMatchObject({ tookBack: [] })
    expect(statSync(kept.path('m', 'a')).ino).toBe(ino)
  })

  it('are put right all or none: a write that fails leaves the file as it was, and its numbers go to the next', () => {
    const kept = new Kept(folder), write = vi.spyOn(kept as unknown as { write(): void }, 'write').mockImplementationOnce(() => { throw Object.assign(new Error('held'), { code: 'EBUSY' }) })
    kept.append('m', 'a', [person('one'), person('two')])
    expect(() => kept.add('m', 'a', [line('three', NOW, { b: [1, 2] })])).toThrow('held')
    expect(theirs(kept)).toEqual(['1 person', '2 person'])
    expect(kept.add('m', 'a', [line('three', NOW, { b: [1, 2] })])).toMatchObject({ lines: [{ n: 3 }], tookBack: [1, 2] })
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('are read nowhere by where they stood before: each is found again', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [person('one'), person('two'), line('three')])
    const marks = [...kept.marks('m', 'a')]
    kept.add('m', 'a', [line('four', NOW, { b: [2] })])
    // The first stands where it stood; the second begins there, and has another length.
    expect(kept.lines('m', 'a', [marks[2]!]).map(({ text }) => text)).toEqual(['one'])
    expect(() => kept.lines('m', 'a', [marks[1]!])).toThrow('MOVED')
    expect(kept.lines('m', 'a', [...kept.marks('m', 'a')]).map(({ n }) => n)).toEqual([4, 3, 2, 1])
  })

  it('are looked for once for all that another computer gives, and its file is written anew once at most', () => {
    const kept = new Kept(folder), count = 1_800
    kept.take('m', 'a', Array.from({ length: count }, (_, i) => ({ n: i + 1, ...person(`${i}`) })))
    const given = Array.from({ length: count }, (_, i): KeptLine => ({ n: count + i + 1, ...line('x', NOW, { from: 'other', program: true, b: [i + 1] }) }))
    looks.length = 0
    expect(kept.take('m', 'a', given)).toEqual({ fresh: count, tookBack: Array.from({ length: count }, (_, i) => i + 1) })
    expect(looks.length).toBeLessThan(10)
    looks.length = 0
    expect(kept.take('m', 'a', given)).toEqual({ fresh: 0, tookBack: [] })
    expect(looks).toEqual([])
    expect(new Set(theirs(kept).map((one) => one.replace(/^\d+ /, '')))).toEqual(new Set(['other, a program']))
  })

  it('are right from the first where they came with the line that tells of them', () => {
    const kept = new Kept(folder)
    expect(kept.take('m', 'a', [{ n: 7, ...person('one') }, { n: 9, ...line('two', NOW, { from: 'other', program: true, b: [7] }) }])).toEqual({ fresh: 2, tookBack: [] })
    expect(theirs(kept)).toEqual(['7 other, a program', '9 other, a program'])
  })
})

describe('a command an agent ran, as files from before have it', () => {
  const ran = (text: string, at = NOW): Omit<KeptLine, 'n'> => line(text, at, { from: 'tool' as 'agent' })
  const all = (): string[] => readFileSync(join(folder, 'events', 'm', 'a.jsonl'), 'utf8').trim().split('\n').map((one) => { const { n, text } = JSON.parse(one) as KeptLine; return `${n} ${text}` })

  it('is no message for anybody', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [ran('ls'), line('one'), ran('make'), line('two', NOW, { update: true }), ran('make'), ran('make')])
    expect(texts(kept)).toEqual(['2 one', '4 two'])
    expect(texts(kept, { limit: 1 })).toEqual(['4 two'])
    expect([texts(kept, { before: 4, limit: 1 }), texts(kept, { after: 0, limit: 1 }), texts(kept, { after: 4 })]).toEqual([['2 one'], ['2 one'], []])
    expect(texts(kept, { by: 'tool' })).toEqual([])
    expect(kept.find('m', 'a', () => true)?.n).toBe(4)
    expect(kept.find('m', 'a', () => true, 'make')).toBe(null)
    expect(kept.findAll('m', 'a', () => true, '', 9).map(({ n }) => n)).toEqual([4, 2])
    expect(kept.tail('m', 'a', 1).map(({ n }) => n)).toEqual([2, 4])
    expect(kept.lines('m', 'a', [...kept.marks('m', 'a')]).map(({ n }) => n)).toEqual([4, 2])
  })

  it('has a number that is given to no other, whatever its file goes through', async () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [ran('old', NOW - 40 * DAY), line('gone', NOW - 40 * DAY), ran('ls', NOW - DAY), line('one', NOW - DAY, { from: 'person' }), ran('make')], 10)
    expect([kept.last('m', 'a'), new Kept(folder).last('m', 'a'), kept.newest('m').get('a')!.n, kept.highest()]).toEqual([15, 15, 15, 15])
    await kept.prune(NOW)
    expect(all()).toEqual(['13 ls', '14 one', '15 make'])
    kept.amend('m', 'a', (one) => (one.from === 'person' ? { ...one, from: 'other' } : one))
    expect(all()).toEqual(['13 ls', '14 one', '15 make'])
    // In front of the oldest there is, be it no message.
    expect(kept.prepend('m', 'a', [line('before', NOW - DAY)], 11).map(({ n }) => n)).toEqual([12])
    expect(all()).toEqual(['12 before', '13 ls', '14 one', '15 make'])
    kept.dropUntil('m', 'a', new Date(NOW - DAY).toISOString())
    expect(all()).toEqual(['15 make'])
    expect(new Kept(folder).append('m', 'a', [line('two')])[0]!.n).toBe(16)
    expect(texts(kept)).toEqual(['16 two'])
  })

  it('stays where the lines beside it are put right', () => {
    const kept = new Kept(folder)
    kept.append('m', 'a', [line('fix it', NOW, { from: 'person' }), ran('make')])
    expect(kept.add('m', 'a', [line('done', NOW, { b: [1] })]).tookBack).toEqual([1])
    expect(all()).toEqual(['1 fix it', '2 make', '3 done'])
  })
})
