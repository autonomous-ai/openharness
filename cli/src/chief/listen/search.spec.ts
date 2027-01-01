import { mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChiefAgent } from '../types.js'
import { Kept } from './kept.js'
import { search, WRITERS } from './search.js'

const START = Date.parse('2026-12-20T00:00:00.000Z')
let folder: string
let kept: Kept
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-search-')); kept = new Kept(folder) })
afterEach(() => { rmSync(folder, { recursive: true, force: true }) })

const agentOf = (machine: string, id: string): ChiefAgent => ({ id, machine }) as ChiefAgent
/** Each at its hour. The file is as new as its last line, as a file that is written on is. */
function write(agent: string, lines: Array<[hour: number, text: string]>, machine = 'm'): void {
  kept.append(machine, agent, lines.map(([hour, text]) => ({ at: new Date(START + hour * 3_600_000).toISOString(), from: 'agent', text })))
  const at = new Date(START + lines.at(-1)![0] * 3_600_000)
  utimesSync(kept.path(machine, agent), at, at)
}
const find = async (words: string, options = {}): Promise<string[]> => (await search(kept, words, { agentOf, ...options })).map(({ agent, message }) => `${agent.id}: ${message.text}`)

it('finds what has the words, in any order and case, what has all of them first and the newest of these before the others', async () => {
  write('a', [[1, 'The build is green'], [5, 'green light for the build'], [6, 'the build is red']])
  write('b', [[3, 'BUILD: Green again'], [4, 'nothing here']])
  expect(await find('green build')).toEqual(['a: green light for the build', 'b: BUILD: Green again', 'a: The build is green', 'a: the build is red'])
  expect(await find('purple')).toEqual([])
  expect(await find('  ')).toEqual([])
})

it('reads a long file in small blocks from its end, and no further than it has to', async () => {
  write('a', Array.from({ length: 4_000 }, (_, n): [number, string] => [n / 10, `${n === 3 ? 'harbor' : 'garden'} ${n} ${'of the page '.repeat(20)}`]))
  const handle = await open(kept.path('m', 'a')), read = vi.spyOn(Object.getPrototypeOf(handle) as typeof handle, 'read')
  await handle.close()
  const lengths = (): number[] => read.mock.calls.splice(0).map((call) => (call as unknown as [Buffer, number, number])[2])
  try {
    expect((await find('harbor'))[0]).toMatch(/^a: harbor 3 /)
    const all = lengths()
    expect(Math.max(...all)).toBe(64 * 1024)
    expect((await find('garden', { limit: 1 }))[0]).toMatch(/^a: garden 3999 /)
    expect(lengths().length).toBeLessThan(all.length)
  } finally { read.mockRestore() }
})

// A conversation that is taken up again is kept behind what was said since.
it('finds what was said before the older words of a conversation taken up later', async () => {
  const page = 'of the page '.repeat(40), lines = (from: number, n: number): Array<[number, string]> => Array.from({ length: n }, (_, i) => [from + i / 200, `line ${i} ${page}`])
  write('a', [...lines(20, 40), [21, 'The harbor film is cut'], ...lines(1, 300), ...lines(22, 20)])
  expect(await find('harbor film', { since: new Date(START + 17 * 3_600_000).toISOString() })).toEqual(['a: The harbor film is cut'])
})

it('says how much of the words each has: a rare one is more of them than a common one', async () => {
  write('a', [[1, 'The harbor film is cut'], ...Array.from({ length: 40 }, (_, i): [number, string] => [2 + i / 100, `film ${i}`])])
  const found = await search(kept, 'harbor film', { agentOf, limit: 40 })
  expect(found[0]).toMatchObject({ part: 1, message: { text: 'The harbor film is cut' } })
  expect(found[1]!.part).toBeLessThan(0.3)
  write('b', [[3, 'harbor again']])
  expect((await search(kept, 'harbor film', { agentOf })).find(({ agent }) => agent.id === 'b')!.part).toBeGreaterThan(0.7)
  // One that nobody wrote may be one that was heard wrong: beside a rare one it is not missed, beside a common one it is.
  expect((await search(kept, 'harbor flim', { agentOf }))[0]!.part).toBeGreaterThan(0.6)
  expect((await search(kept, 'film habror', { agentOf }))[0]!.part).toBeLessThan(0.55)
})

it('puts an answer before what was told in passing, between two calls', async () => {
  kept.append('m', 'a', [{ at: new Date(START + 3_600_000).toISOString(), from: 'agent', text: 'The export is ready.' }, { at: new Date(START + 7_200_000).toISOString(), from: 'agent', text: 'The export is ready, but one file is odd: reading that one again.', update: true }])
  expect(await find('export ready')).toEqual(['a: The export is ready.', 'a: The export is ready, but one file is odd: reading that one again.'])
  expect((await search(kept, 'export ready', { agentOf })).map(({ message }) => message.update)).toEqual([undefined, true])
})

it('finds an answer behind any number of words told in passing since', async () => {
  const at = (minute: number): string => new Date(START + minute * 60_000).toISOString()
  kept.append('m', 'a', [{ at: at(0), from: 'agent', text: 'The export is ready.' }, ...Array.from({ length: 60 }, (_, i) => ({ at: at(1 + i), from: 'agent' as const, text: `Export ${i} is ready to be read.`, update: true as const }))])
  expect((await find('export ready', { limit: 6 }))[0]).toBe('a: The export is ready.')
})

it('finds what calls it as an answer would, however many have its word alone', async () => {
  write('a', [[1, 'Your own printer does 80 pages a minute.'], ...Array.from({ length: 150 }, (_, i): [number, string] => [2 + i / 100, `The printer was asked again, for the ${i}th time.`])])
  expect(await find('printer', { limit: 6 })).not.toContain('a: Your own printer does 80 pages a minute.')
  expect((await find('printer', { limit: 6, called: /your (?:\w+ )?printer/i }))[0]).toBe('a: Your own printer does 80 pages a minute.')
  // Three of these at most come before what is newer.
  write('b', Array.from({ length: 9 }, (_, i): [number, string] => [i / 100, `Your printer is on its way, day ${i}.`]))
  const found = await find('printer', { limit: 6, called: /your (?:\w+ )?printer/i })
  expect(found.map((one) => /your/i.test(one))).toEqual([true, true, true, false, false, false])
})

it('finds what has the words near to one another behind newer ones that have them a page apart', async () => {
  write('a', [[1, 'The price of the kitchen is 40'], ...Array.from({ length: 20 }, (_, i): [number, string] => [2 + i / 100, `Price list ${i} came. ${'More on that below. '.repeat(120)}Somebody cleaned the kitchen.`])])
  expect((await find('kitchen price', { limit: 6 }))[0]).toBe('a: The price of the kitchen is 40')
})

it('puts what is new before what is old, and what has the words near to one another before what has them a page apart', async () => {
  write('a', [[1, 'The price of the kitchen is 40'], [100, 'The price of the kitchen is 50']])
  expect(await find('kitchen price')).toEqual(['a: The price of the kitchen is 50', 'a: The price of the kitchen is 40'])
  write('b', [[101, `The price list came. ${'More on that below. '.repeat(120)}Somebody cleaned the kitchen.`]])
  expect((await find('kitchen price'))[0]).toBe('a: The price of the kitchen is 50')
})

it('takes a word only where one begins with it, and what an agent is called for a word of all it writes', async () => {
  write('a', [[1, 'the commit is in'], [2, 'we limit it']])
  expect(await find('mit')).toEqual([])
  expect(await find('commi')).toEqual(['a: the commit is in'])
  write('b', [[3, 'all five have a price now']])
  const called = (machine: string, id: string): ChiefAgent => ({ ...agentOf(machine, id), name: id === 'b' ? 'MIT projects' : 'Site' })
  expect((await search(kept, 'mit price', { agentOf: called })).map(({ message, part }) => [message.text, part])).toEqual([['all five have a price now', 1]])
})

it('finds a word with a letter that is no English one, large or small', async () => {
  write('a', [[1, 'Đèn đã sáng'], [2, 'cái đèn này']])
  expect(await find('đèn')).toHaveLength(2)
  expect(await find('ĐÈN')).toHaveLength(2)
})

it('finds words with marks, quotes and line ends in them', async () => {
  write('a', [[1, 'Người dùng CHỌN bản này\nđã xong'], [2, 'he said "ship it" and C:\\new\\path'], [3, 'emoji 😀 here']])
  expect(await find('người chọn')).toHaveLength(1)
  expect(await find('NGƯỜI đã')).toHaveLength(1)
  expect(await find('"ship')).toHaveLength(1)
  expect(await find('c:\\new')).toHaveLength(1)
  expect(await find('😀')).toHaveLength(1)
  // Only the words of a message: not its author, its time or its number.
  expect(await find('agent')).toEqual([])
  expect(await find('2026')).toEqual([])
})

it('costs no more for a word that every line has beside one that none has', async () => {
  write('a', Array.from({ length: 12_000 }, (_, i): [number, string] => [i / 1_000, `the build number ${i} ${'and so on '.repeat(20)}`]))
  const cost = async (words: string, first: string | undefined): Promise<number> => { const from = performance.now(); expect((await find(words))[0]).toBe(first); return performance.now() - from }
  const one = await cost('zebra', undefined), newest = `a: the build number 11999 ${'and so on '.repeat(20)}`
  expect(await cost('build zebra', newest)).toBeLessThan(one * 10 + 100)
  // Also where the other word is in the file, and in none of those lines.
  write('b', [[13, 'a zebra']])
  expect(await cost('build zebra', 'b: a zebra')).toBeLessThan(one * 10 + 100)
})

it('keeps to one agent, to a time, and to so many', async () => {
  write('a', Array.from({ length: 30 }, (_, i): [number, string] => [i, `deploy ${i}`]))
  write('b', [[40, 'deploy b']])
  expect(await find('deploy')).toHaveLength(20)
  expect(await find('deploy', { limit: 2 })).toEqual(['b: deploy b', 'a: deploy 29'])
  expect(await find('deploy', { agents: ['a'], limit: 1 })).toEqual(['a: deploy 29'])
  expect(await find('deploy', { since: new Date(START + 28 * 3_600_000).toISOString() })).toEqual(['b: deploy b', 'a: deploy 29', 'a: deploy 28'])
})

it('finds a message over the edge of what is read at once', async () => {
  write('a', Array.from({ length: 400 }, (_, i): [number, string] => [i / 10, `${i === 3 ? 'needle' : 'hay'} ${'x'.repeat(7_000)} ${i}`]))
  expect(await find('needle')).toHaveLength(1)
  expect(await find('hay', { limit: 200 })).toHaveLength(200)
  expect((await find('hay 399'))[0].endsWith(' 399')).toBe(true)
})

it('finds what somebody wrote behind any number of notices with the same words', async () => {
  write('a', [[1, 'Scores now: kitchen 74, garden 51'], [2, 'The kitchen score is the best so far']])
  kept.append('m', 'a', Array.from({ length: 300 }, (_, i) => ({ at: new Date(START + (3 + i) * 3_600_000).toISOString(), from: 'harness' as const, text: `kitchen score ${i} not reached` })))
  expect(await find('kitchen score', { limit: 8 })).toHaveLength(8)
  expect(await find('kitchen score', { limit: 8, by: WRITERS })).toEqual(['a: The kitchen score is the best so far', 'a: Scores now: kitchen 74, garden 51'])
  // What the person said of it, behind any number of agents that wrote to one another.
  kept.append('m', 'a', [{ at: new Date(START + 400 * 3_600_000).toISOString(), from: 'person', text: 'The kitchen score is all I want to hear of' }, ...Array.from({ length: 60 }, (_, i) => ({ at: new Date(START + (401 + i) * 3_600_000).toISOString(), from: 'other' as const, text: `kitchen score ${i}` }))])
  expect(await find('kitchen score', { limit: 8, by: ['person'] })).toEqual(['a: The kitchen score is all I want to hear of'])
})

it('finds no command an agent ran, which files from before still have, nor counts one', async () => {
  write('a', [[1, 'The kitchen score is the best so far']])
  write('b', [[2, 'The kitchen is warm'], [3, 'The garden score is low']])
  const part = async (): Promise<number[]> => (await search(kept, 'kitchen score', { agentOf })).map((one) => one.part), before = await part()
  kept.append('m', 'a', Array.from({ length: 300 }, (_, i) => ({ at: new Date(START + (4 + i) * 3_600_000).toISOString(), from: 'tool' as 'agent', text: `cat kitchen-${i}.txt | score` })))
  expect(await find('kitchen score')).toEqual(['a: The kitchen score is the best so far', 'b: The garden score is low', 'b: The kitchen is warm'])
  expect(await part()).toEqual(before)
  expect(await find('txt')).toEqual([])
})

it('shows nothing of an agent that is no longer known', async () => {
  write('a', [[1, 'deploy']])
  write('gone', [[2, 'deploy']])
  expect((await search(kept, 'deploy', { agentOf: (machine, id) => (id === 'gone' ? undefined : agentOf(machine, id)) })).map(({ agent }) => agent.id)).toEqual(['a'])
})
