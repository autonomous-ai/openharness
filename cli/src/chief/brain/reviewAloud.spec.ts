// What a second reader found in what is said of a project aloud (passing.ts, page.ts, going.ts), each as it went wrong.
import { describe, expect, it } from 'vitest'
import type { Step, Trace } from '../types.js'
import { everything, GOING_LETTERS, project } from './going.js'
import type { Tongue } from './heard.js'
import type { Notes } from './notes.js'
import { PAGE_MOST, sectionsOf, stamp, writeSection } from './page.js'
import { aloudOf, faultsOf, fromPoints, openPassing } from './passing.js'

// A Tuesday.
const NOW = new Date(2026, 11, 29, 14, 30).getTime()
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const write = (page: string, name: string, lines: string[], at = NOW, now = NOW): string => {
  const done = writeSection(page, name, lines.map((line) => `${line} (${stamp(at)})`), now)
  if (!done.ok) throw new Error(done.why)
  return done.page
}
/** The page, with what the model says of each project: [versions] in turn, and what it is not sure of. */
async function aloud(page: string, versions: string[], { refuses = [], at = NOW, tongues = [] }: { refuses?: string[]; at?: number; tongues?: Tongue[] } = {}): Promise<{ page: string; held: string[]; code: string[] }> {
  const held: string[] = [], code: string[] = [], rest = [...versions]
  const notes = { page: () => page, writePage: (next: string) => { if (Buffer.byteLength(next) > PAGE_MOST) throw new Error('the page is too long'); page = next } } as Notes
  const it = openPassing({ notes, tongues: () => tongues, trace: ((step: Step) => { code.push(...step.code ?? []); return 's' }) as unknown as Trace, log: (line) => { throw new Error(line) }, signal: new AbortController().signal, now: () => at, ask: {
    passing: async () => ({ text: rest.shift() ?? '{}', ms: 1 }),
    borne: async (text) => { const said = /The sentence: "(.*)"$/.exec(text)![1]!; held.push(said); return refuses.some((one) => said.includes(one)) ? -4 : 6 },
  } })
  it.look()
  await it.done()
  return { page, held, code }
}
const en = (...said: string[]): string => JSON.stringify({ en: said })
const all = (page: string, more: { now?: number; before?: Array<{ t: string; said: string }>; heard?: string } = {}): string | undefined =>
  everything({ page, open: [], agentOf: () => undefined, behind: { agents: 0, starting: false }, before: [], tongue: 'en', now: NOW, ...more })?.text
const its = (page: string, now = NOW): string[] => aloudOf(sectionsOf(page, now)[0]!, 'en', now)

describe('what is broken is always said', () => {
  const page = write('', 'Shop', ['The new menu page is live', 'Card payments fail on phones since noon'])

  it('where none of the sentences tells of it, by code, among all the others and by itself', async () => {
    const { page: said } = await aloud(page, [en('The shop\'s new menu page is live.', 'Photos of the cakes come next.')])
    expect(all(said)).toMatch(/payments fail/)
    expect(project({ page: said, open: [], agentOf: () => undefined, heard: 'And the shop?', tongue: 'en', now: NOW })!.text).toMatch(/payments fail/)
  })
  it('where only a later sentence tells of it, that one is what they hear among the others', async () => {
    const { page: said } = await aloud(page, [en('The shop\'s new menu page is live.', 'Nobody can pay on a phone.')])
    expect(all(said)).toContain('Nobody can pay on a phone.')
  })
  it('in no words of the agents\', where it cannot be said as it stands', async () => {
    const { page: said } = await aloud(write('', 'Shop', ['The new menu page is live', 'Stuck: pump-7b2d restarts, see logs/pump.log']), [en('The shop\'s new menu page is live.')])
    expect(all(said)).toContain('Something is stuck there.')
  })
  it('and nothing is added where it is told, or where it is mended', async () => {
    const { page: told } = await aloud(page, [en('Nobody can pay on a phone in the shop.')])
    expect(all(told)).toBe('Nothing waits for you. Nobody can pay on a phone in the shop.')
    const { page: mended } = await aloud(write('', 'Shop', ['Card payments failed on phones and are fixed']), [en('The shop takes cards on phones.')])
    expect(all(mended)).toBe('Nothing waits for you. The shop takes cards on phones.')
  })
})

it('Think can write its page whatever is said of the projects on it, and what is said of those that moved last stays', async () => {
  const line = 'The new page for this part of the work is there, and the next one is drawn by the end of it'
  let page = ''
  for (let i = 0; i < 24; i++) page = write(page, `Project ${String.fromCharCode(65 + i)}`, [line, `${line} too`, 'It is quick'], NOW - (24 - i) * MINUTE)
  const count = sectionsOf(page, NOW).length
  expect(count).toBe(24)
  const long = 'It has a photo of every cake we bake, with its price and what went into it.', dài = 'Có ảnh của từng chiếc bánh mà tiệm đang bán, kèm giá và mọi thứ đã làm nên nó.'
  const { page: said } = await aloud(page, Array.from({ length: 200 }, () => JSON.stringify({ en: ['The new page is there.', long, long], vi: ['Trang mới đã có rồi.', dài, dài] })), { tongues: ['vi'] })
  expect(Buffer.byteLength(said)).toBeLessThanOrEqual(PAGE_MOST)
  const next = write(said, 'Project A', ['Something else is there now'])
  expect(Buffer.byteLength(next)).toBeLessThanOrEqual(PAGE_MOST)
  const now = sectionsOf(next, NOW)
  expect([now.length, now[0]!.project]).toEqual([24, 'Project A'])
  // Each still has its first sentence, and the newest all of them.
  expect(now.slice(1).every((s) => aloudOf(s, 'en', NOW).length > 0)).toBe(true)
  expect(aloudOf(now[1]!, 'en', NOW)).toHaveLength(3)
})

describe('a condition is never cut off', () => {
  it('where there is no time for all of a sentence', () => {
    const others = write(write('', 'Garden', ['The plant list has to be with the city by Thursday']), 'Porch', ['Both offers for the porch have to be answered by Wednesday, the second one is lower by 800 dollars'])
    const page = write(others, 'Doorbell', ['Doorbell launches on Thursday at ten, if the test of tonight passes without one false ring'], NOW - 5 * MINUTE)
    const said = all(page)!
    expect(said.length).toBeLessThanOrEqual(GOING_LETTERS)
    if (/Doorbell launches/.test(said)) expect(said).toMatch(/if the test/)
  })
  it('where code says the beginning of a point', () => {
    const of = (line: string): string | undefined => fromPoints(sectionsOf(write('', 'Doorbell', [line]), NOW)[0]!, 'en', NOW)
    expect(of('Launch on Friday at 10:00, only if the night run on all three of the test bells passes without one false ring')).toBeUndefined()
    expect(of('The bell is live, but it rings at night in every house where a cat sleeps in front of the door and fails to stop')).not.toBe('The bell is live.')
    expect(of('Launch on Friday at 10:00; the box is drawn, and the leaflet that goes in it is with the printer since the morning')).toBe('Launch on Friday at 10:00; the box is drawn.')
  })
})

it('a sentence that leans on the one before it goes with it, and is judged with it', async () => {
  const page = write('', 'Doorbell', ['The app opens in 0.4 s', 'The sensor fails at night, its fix joins Thursday\'s build'])
  const one = await aloud(page, [en('The app opens at once now.', 'The sensor fails at night.', 'It is fixed on Thursday.')], { refuses: ['The sensor fails at night.'] })
  expect(its(one.page).join(' ')).not.toContain('fixed on Thursday')
  const two = await aloud(page, [en('The app opens at once now.', 'The sensor fails at night.', 'It is fixed on Thursday.')])
  expect(its(two.page)).toEqual(['The app opens at once now.', 'The sensor fails at night.', 'It\'s fixed on Thursday.'])
  expect(two.held).toContain('The sensor fails at night. It\'s fixed on Thursday.')
})

it('the same words written again on another day are asked for anew: their "tomorrow" is another one', async () => {
  const yesterday = NOW - DAY, page = write('', 'Shop', ['It opens tomorrow'], yesterday, yesterday)
  const { page: said } = await aloud(page, [en('The shop opens tomorrow.')], { at: yesterday })
  expect(its(write(said, 'Shop', ['It opens tomorrow'], NOW))).toEqual([])
  // Written again on the same day they stand.
  expect(its(write(said, 'Shop', ['It opens tomorrow'], yesterday + HOUR), yesterday + HOUR)).toEqual(['The shop opens tomorrow.'])
})

it.each([['The next build comes at twelve forty.', 'The next build is at 12:40'], ['The next build comes at 12:40.', 'The next build is at 12:40'], ['Two more updates come by seven thirty.', 'Two more updates by 19:30'], ['The market opens tomorrow at nine.', 'The market opens tomorrow at 9:00']])(
  'a time that has passed since is over: %s', async (sentence, line) => {
    const then = new Date(2026, 11, 29, 12, 5).getTime(), page = write('', 'Kettle', [line], then, then)
    const { page: said } = await aloud(page, [en(sentence)], { at: then })
    expect(its(said, then + 10 * MINUTE)).toHaveLength(1)
    const later = then + (line.includes('tomorrow') ? DAY : 8 * HOUR)
    expect(its(said, later)).toEqual([])
    expect(fromPoints(sectionsOf(said, later)[0]!, 'en', later)).toBeUndefined()
  })
it('and one that something was done at is not', async () => {
  const then = new Date(2026, 11, 29, 12, 50).getTime(), { page } = await aloud(write('', 'Kettle', ['The build of 12:40 passed'], then, then), [en('The build of twelve forty passed.')], { at: then })
  expect(its(page, then + 8 * HOUR)).toEqual(['The build of twelve forty passed.'])
})

it.each([
  ['The menu page opens in March.', 'March'], ['The menu page opens next week.', 'next week'], ['The menu page opens at the end of the month.', 'the end of the month'], ['It rings five times an hour.', 'five'],
])('it names no month, no week and no small number that its notes do not: %s', (said, what) => {
  const points = [`The menu page opens soon (${stamp(NOW)})`, `7 false rings an hour (${stamp(NOW)})`]
  expect(faultsOf(said, { project: 'Shop', points, tongue: 'en', now: NOW }).join()).toContain(what)
})
it('and those that they have it may', () => {
  const of = (said: string, ...notes: string[]): string[] => faultsOf(said, { project: 'Shop', points: notes.map((one) => `${one} (${stamp(NOW)})`), tongue: 'en', now: NOW })
  expect(of('It rings seven times an hour.', '7 false rings an hour')).toEqual([])
  expect(of('The menu page opens in March.', 'The menu page opens on 3 March')).toEqual([])
  expect(of('It may open next week.', 'It opens next week at the earliest')).toEqual([])
  expect(of('This one opens soon.', 'The menu page opens soon')).toEqual([])
})

it('"anything new?" tells what is new of a project whose first sentence is as it was', async () => {
  const early = NOW - 40 * MINUTE, first = await aloud(write('', 'Shop', ['It opens on Friday'], early, early), [en('The shop opens on Friday.', 'The menu is drawn.')], { at: early })
  const heard = [{ t: new Date(NOW - 30 * MINUTE).toISOString(), said: all(first.page, { now: NOW - 30 * MINUTE })! }]
  const second = await aloud(write(first.page, 'Shop', ['It opens on Friday', 'Photos of the cakes are in']), [en('The shop opens on Friday.', 'Photos of the cakes are in.')])
  expect(all(second.page, { before: heard, heard: 'Anything new?' })).toMatch(/^This is new .*photos of the cakes are in/)
  expect(all(first.page, { before: heard, heard: 'Anything new?' })).toMatch(/^Nothing new/)
})
