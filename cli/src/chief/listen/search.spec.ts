import { mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ChiefAgent } from '../types.js'
import { Kept } from './kept.js'
import { search } from './search.js'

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

it('finds what holds every word, in any order and case, newest first over every agent', async () => {
  write('a', [[1, 'The build is green'], [5, 'green light for the build'], [6, 'the build is red']])
  write('b', [[3, 'BUILD: Green again'], [4, 'nothing here']])
  expect(await find('green build')).toEqual(['a: green light for the build', 'b: BUILD: Green again', 'a: The build is green'])
  expect(await find('green purple')).toEqual([])
  expect(await find('  ')).toEqual([])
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
  const cost = async (words: string): Promise<number> => { const from = performance.now(); expect(await find(words)).toEqual([]); return performance.now() - from }
  const one = await cost('zebra')
  expect(await cost('build zebra')).toBeLessThan(one * 10 + 100)
  // Also where the other word is in the file, and in none of those lines.
  write('b', [[13, 'a zebra']])
  expect(await cost('build zebra')).toBeLessThan(one * 10 + 100)
})

it('keeps to one agent, to a time, and to so many', async () => {
  write('a', Array.from({ length: 30 }, (_, i): [number, string] => [i, `deploy ${i}`]))
  write('b', [[40, 'deploy b']])
  expect(await find('deploy')).toHaveLength(20)
  expect(await find('deploy', { limit: 2 })).toEqual(['b: deploy b', 'a: deploy 29'])
  expect(await find('deploy', { agent: 'a', limit: 1 })).toEqual(['a: deploy 29'])
  expect(await find('deploy', { since: new Date(START + 28 * 3_600_000).toISOString() })).toEqual(['b: deploy b', 'a: deploy 29', 'a: deploy 28'])
})

it('finds a message over the edge of what is read at once', async () => {
  write('a', Array.from({ length: 400 }, (_, i): [number, string] => [i / 10, `${i === 3 ? 'needle' : 'hay'} ${'x'.repeat(7_000)} ${i}`]))
  expect(await find('needle')).toHaveLength(1)
  expect(await find('hay', { limit: 200 })).toHaveLength(200)
  expect((await find('hay 399'))[0].endsWith(' 399')).toBe(true)
})

it('finds what somebody wrote behind any number of commands with the same words', async () => {
  write('a', [[1, 'Scores now: kitchen 74, garden 51'], [2, 'The kitchen score is the best so far']])
  kept.append('m', 'a', Array.from({ length: 300 }, (_, i) => ({ at: new Date(START + (3 + i) * 3_600_000).toISOString(), from: i % 9 ? 'tool' as const : 'harness' as const, text: `cat kitchen-${i}.txt | score` })))
  expect(await find('kitchen score', { limit: 8 })).toHaveLength(8)
  expect(await find('kitchen score', { limit: 8, said: true })).toEqual(['a: The kitchen score is the best so far', 'a: Scores now: kitchen 74, garden 51'])
})

it('shows nothing of an agent that is no longer known', async () => {
  write('a', [[1, 'deploy']])
  write('gone', [[2, 'deploy']])
  expect((await search(kept, 'deploy', { agentOf: (machine, id) => (id === 'gone' ? undefined : agentOf(machine, id)) })).map(({ agent }) => agent.id)).toEqual(['a'])
})
