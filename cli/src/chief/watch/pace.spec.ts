import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openPace, paceFile, type Pace } from './pace.js'

let folder: string, clock: number, said: string[], count: number, pace: ReturnType<typeof openPace>
const open = () => { pace = openPace(folder, (line) => said.push(line), () => clock) }
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-pace-')); clock = Date.parse('2026-12-29T03:00:00.000Z'); said = []; count = 0; open() })
afterEach(() => { pace.close(); rmSync(folder, { recursive: true, force: true }) })
const told = (): Pace | null => (JSON.parse(readFileSync(paceFile(folder), 'utf8')) as { pace: Pace | null }).pace
const later = (ms: number) => { clock += ms }
/** A look's call at so many letters a second, or one that failed. */
const look = (speed: number, failed?: string) => { const id = `l${++count}`; later(20_000); pace.step(id, { kind: 'look' }); pace.step(id, { runs: [failed ? { out: '', ms: 5_000, failed } : { out: 'x'.repeat(400), ms: 400_000 / speed }] }) }
const talk = (first: number, speed: number) => { later(20_000); pace.step(`t${++count}`, { kind: 'talk', runs: [{ out: 'x'.repeat(100), ms: 100_000 / speed, first }] }) }
const times = (n: number, what: () => void) => { for (let i = 0; i < n; i++) what() }

it('says nothing of a model as fast as it is all day, nor before it knows what is usual', () => {
  times(9, () => look(40))
  times(40, () => look(400))
  // One long wait, and calls that are now a little faster and now a little slower.
  times(1, () => look(20)); times(20, () => { look(300); look(500) })
  expect(said).toEqual([])
})

it('says that it is slow by the person\'s own wait, once, and when it is over; what was slow is not what is usual', () => {
  times(15, () => { look(400); talk(500, 200) })
  times(60, () => { look(90); talk(4_000, 45) })
  expect(said).toEqual(['the model is slow: first words after 4 s, usually 0.5'])
  expect(told()).toMatchObject({ is: 'slow', what: 'first', now: 4_000, usual: 500 })
  times(6, () => { look(400); talk(500, 200) })
  expect(said.slice(1)).toEqual([expect.stringMatching(/^the model is as fast as usual again, after 4\d min$/)])
  expect(told()).toBeNull()
})

it('says how long a call takes when the person asked nothing', () => {
  times(20, () => look(400))
  times(10, () => look(100))
  expect(said).toEqual(['the model is slow: an answer after 4 s, usually 1'])
  expect(told()).toMatchObject({ what: 'whole', now: 4_000, usual: 1_000, since: expect.any(String) })
})

it('says that it does not answer, with since when, and that it does again', () => {
  times(3, () => look(400))
  const began = clock + 20_000 - 5_000
  // Three at once are one moment.
  later(20_000); pace.step('three', { kind: 'look', runs: [1, 2, 3].map((n) => ({ out: '', ms: 5_000 - n, failed: 'unreachable' })) })
  expect(said).toEqual([])
  look(0, 'timeout')
  expect(said).toEqual(['the model does not answer, for 25 s now'])
  expect(told()).toEqual({ is: 'silent', since: new Date(began + 1).toISOString() })
  later(600_000); look(400)
  expect(said.at(-1)).toBe('the model answers again, after 11 min')
  expect(told()).toBeNull()
})

// The notes wait a quarter of an hour for a program that is not there, and nothing else was asked that evening: three of these, and the look back stood still from 18:22 to 20:54 (2027-01-01).
it('takes none for silence that are each a while apart, as what was not answered then says nothing of now', () => {
  times(6, () => { later(900_050); pace.step(`n${++count}`, { kind: 'think', runs: [{ out: '', ms: 900_000, failed: 'timeout' }] }) })
  expect(said).toEqual([])
  expect(pace.is()).toBeUndefined()
})

it('does not know of a silence any more once nothing was asked for a while: who waits for it to end would wait for ever', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    pace.close(); open()
    times(3, () => look(0, 'timeout'))
    later(14 * 60_000); vi.advanceTimersByTime(60_000)
    expect(pace.is()).toBe('silent')
    later(2 * 60_000); vi.advanceTimersByTime(60_000)
    expect(pace.is()).toBeUndefined()
    expect(told()).toBeNull()
    expect(said).toEqual([expect.stringContaining('the model does not answer'), 'the model was not asked for a while: nobody knows whether it answers, after 17 min'])
  } finally { vi.useRealTimers() }
})

it('says how it is now to who would rather wait, and nothing before it can tell or once nothing was asked for a while', () => {
  times(19, () => look(400))
  expect(pace.is()).toBeUndefined()
  look(400)
  expect(pace.is()).toBe('usual')
  later(16 * 60_000)
  expect(pace.is()).toBeUndefined()
  times(10, () => look(100))
  expect(pace.is()).toBe('slow')
  times(3, () => look(0, 'timeout'))
  expect(pace.is()).toBe('silent')
})

it('takes no call that Chief stopped itself for silence, and none twice', () => {
  times(10, () => look(0, 'cancelled'))
  for (let i = 0; i < 5; i++) pace.step('one', { kind: 'look', runs: [{ out: '', ms: 5_000, failed: 'timeout' }] })
  expect(said).toEqual([])
})

it('counts the time of its tools to them, not to the model', () => {
  const think = (tool: number) => { later(20_000); pace.step(`k${++count}`, { kind: 'think', runs: [{ out: 'x'.repeat(100), ms: 1_000 + tool, tools: [{ name: 'read_agent', in: '{}', out: '', ms: tool }] }] }) }
  times(20, () => think(10)); times(20, () => think(60_000))
  expect(said).toEqual([])
})

it('knows after a restart what is usual, and keeps no word of anyone', () => {
  times(20, () => look(400))
  pace.step('w', { kind: 'look', title: 'Looked at the lamp', in: 'secret', runs: [{ out: 'secret', ms: 15 }] })
  pace.close(); open()
  expect(readFileSync(paceFile(folder), 'utf8')).not.toMatch(/secret|lamp/)
  times(10, () => look(100))
  expect(said).toHaveLength(1)
  // One nobody can read costs nothing but that.
  pace.close(); writeFileSync(paceFile(folder), '{"calls":[{"at":'); open(); look(400)
  expect(existsSync(paceFile(folder))).toBe(true)
})
