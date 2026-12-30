import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isFileName, Kept, KEPT_DAYS, type KeptLine } from './kept.js'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-29T09:00:00.000Z')
let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-kept-')) })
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
