import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Step } from '../types.js'
import { Book } from '../shared/book.js'
import { dropSteps, keepSteps, openTrace, stepsFiles, stepsFolder } from './store.js'

const DAY = 86_400_000
const NOON = Date.parse('2026-12-29T12:00:00Z')
const unwatched = () => mkdtempSync(join(tmpdir(), 'chief-steps-'))
/** Of one who watches. */
const fresh = () => { const folder = unwatched(); keepSteps(folder); return folder }
const lines = (folder: string, name = '2026-12-29.jsonl'): Step[] =>
  readFileSync(join(folder, 'steps', name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Step)

describe('openTrace', () => {
  it('writes each step in order, whole, for this account alone', async () => {
    const folder = fresh()
    const trace = openTrace(folder, () => {}, { now: () => NOON })
    const ids = Array.from({ length: 500 }, (_, i) => trace({ kind: 'message', title: `step ${i}`, in: 'line\nline' }))
    await trace.close()
    expect(new Set(ids).size).toBe(500)
    expect(lines(folder).map((step) => step.id)).toEqual(ids)
    expect(lines(folder)[7]).toEqual({ id: ids[7], at: '2026-12-29T12:00:00.000Z', kind: 'message', title: 'step 7', in: 'line\nline' })
    if (process.platform !== 'win32') {
      expect(statSync(stepsFolder(folder)).mode & 0o777).toBe(0o700)
      expect(statSync(join(folder, 'steps', '2026-12-29.jsonl')).mode & 0o777).toBe(0o600)
    }
  })

  it('writes none until somebody watches, then each from there on, and none again once they are dropped, with not a word of it in the log', async () => {
    const folder = unwatched(), said: string[] = []
    const trace = openTrace(folder, (line) => said.push(line), { now: () => NOON })
    trace({ kind: 'heard', title: 'private words' })
    // The disk is another turn's work.
    await new Promise((done) => setTimeout(done, 50))
    expect(readdirSync(folder)).toEqual([])
    keepSteps(folder); keepSteps(folder)
    trace({ kind: 'page', title: 'watched' })
    await vi.waitFor(() => expect(lines(folder).map((step) => step.title)).toEqual(['watched']))
    dropSteps(folder); dropSteps(folder)
    trace({ kind: 'page', title: 'not any more' })
    await trace.close()
    expect([existsSync(stepsFolder(folder)), said]).toEqual([false, []])
  })

  it('ends the log after seven days without a look, on a restart or at the next day file', async () => {
    for (const restart of [true, false]) {
      const folder = fresh()
      let now = NOON
      new Book(folder, () => now).write('settings', { steps: true })
      let trace = openTrace(folder, () => {}, { now: () => now })
      trace({ kind: 'page', title: 'last look' })
      await vi.waitFor(() => expect(lines(folder)).toHaveLength(1))
      if (restart) await trace.close()
      now += 7 * DAY
      if (restart) trace = openTrace(folder, () => {}, { now: () => now })
      trace({ kind: 'page', title: 'nothing left' })
      await trace.close()
      expect(existsSync(stepsFolder(folder))).toBe(false)
    }
  })

  it('does not bring back an old off setting or an unclaimed stale directory', async () => {
    for (const oldOff of [true, false]) {
      const folder = fresh()
      if (oldOff) new Book(folder, () => NOON).write('settings', { steps: false })
      const trace = openTrace(folder, () => {}, { now: () => Date.now() + 8 * DAY })
      trace({ kind: 'page', title: 'private' })
      await trace.close()
      expect(existsSync(stepsFolder(folder))).toBe(false)
    }
  })

  it('adds to a step as a second line with its id, and no second time', async () => {
    const folder = fresh()
    const trace = openTrace(folder, () => {}, { now: () => NOON }) as (step: object) => string
    const id = trace({ kind: 'look', title: 'Looking at Site' })
    expect(trace({ id, ms: 900 })).toBe(id)
    await (trace as unknown as { close(): Promise<void> }).close()
    expect(lines(folder)[1]).toEqual({ id, ms: 900 })
  })

  it('keeps a step as it was told, whatever is done to it after', async () => {
    const folder = fresh()
    const trace = openTrace(folder, () => {}, { now: () => NOON })
    const code = ['opened']
    trace({ kind: 'decision', title: 'one', code })
    code.push('closed')
    await trace.close()
    expect(lines(folder)[0].code).toEqual(['opened'])
  })

  it('goes on after another start, past a line a crash cut off', async () => {
    const folder = fresh()
    writeFileSync(join(folder, 'steps', '2026-12-29.jsonl'), '{"id":"old","ti')
    const trace = openTrace(folder, () => {}, { now: () => NOON })
    const id = trace({ kind: 'rule', title: 'new' })
    await trace.close()
    expect(readFileSync(join(folder, 'steps', '2026-12-29.jsonl'), 'utf8').split('\n')[1]).toContain(id)
  })

  it('keeps seven days, and the oldest go first past the most it may hold', async () => {
    const folder = fresh()
    for (let day = 0; day <= 9; day += 1) writeFileSync(join(folder, 'steps', `${new Date(NOON - day * DAY).toISOString().slice(0, 10)}.jsonl`), `${'x'.repeat(100)}\n`)
    writeFileSync(join(folder, 'steps', 'notes.txt'), 'not steps')
    let trace = openTrace(folder, () => {}, { now: () => NOON })
    trace({ kind: 'page', title: 'a' })
    await trace.close()
    expect(await stepsFiles(stepsFolder(folder))).toEqual(['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29'].map((day) => `${day}.jsonl`))
    trace = openTrace(folder, () => {}, { now: () => NOON, bytes: 450 })
    trace({ kind: 'page', title: 'b' })
    await trace.close()
    expect((await stepsFiles(stepsFolder(folder)))[0]).toBe('2026-12-27.jsonl')
    expect(existsSync(join(folder, 'steps', 'notes.txt'))).toBe(true)
  })

  it('goes on in another part when a day is large, the tenth after the ninth', async () => {
    const folder = fresh()
    const trace = openTrace(folder, () => {}, { now: () => NOON, part: 50 })
    for (let i = 0; i < 12; i += 1) {
      trace({ kind: 'page', title: `part ${i}` })
      await vi.waitFor(async () => expect((await stepsFiles(stepsFolder(folder))).flatMap((name) => lines(folder, name))).toHaveLength(i + 1), { interval: 1 })
    }
    await trace.close()
    const files = await stepsFiles(stepsFolder(folder))
    expect(files.slice(0, 2)).toEqual(['2026-12-29.jsonl', '2026-12-29.1.jsonl'])
    expect(files.flatMap((name) => lines(folder, name)).map((step) => step.title)).toEqual(Array.from({ length: 12 }, (_, i) => `part ${i}`))
  })

  it('costs only the step when the disk refuses, says it once, and writes again after', async () => {
    const folder = unwatched()
    writeFileSync(stepsFolder(folder), 'a file where the folder goes')
    const said: string[] = []
    const trace = openTrace(folder, (line) => said.push(line), { now: () => NOON })
    trace({ kind: 'page', title: 'private words' })
    await vi.waitFor(() => expect(said).toHaveLength(1))
    trace({ kind: 'page', title: 'lost too, or kept' })
    rmSync(stepsFolder(folder))
    keepSteps(folder)
    trace({ kind: 'page', title: 'kept' })
    await trace.close()
    expect(said).toEqual([expect.stringMatching(/^steps are not written: E/), 'steps are written again'])
    expect(lines(folder).at(-1)?.title).toBe('kept')
  })

  it('never throws, not for what JSON cannot hold, and does not bring back a folder that was forgotten', async () => {
    const folder = fresh()
    const trace = openTrace(folder, () => {}, { now: () => NOON })
    const round: Record<string, unknown> = {}
    round.round = round
    expect(typeof trace({ kind: 'fault', title: 'x', code: round as never })).toBe('string')
    rmSync(folder, { recursive: true })
    trace({ kind: 'page', title: 'after' })
    await trace.close()
    expect(existsSync(folder)).toBe(false)
    expect(typeof trace({ kind: 'page', title: 'after close' })).toBe('string')
  })

  it('holds no more than it may for a slow disk', async () => {
    const folder = fresh()
    const trace = openTrace(folder, () => {}, { now: () => NOON, waiting: 1000 })
    for (let i = 0; i < 50; i += 1) trace({ kind: 'page', title: 'x'.repeat(100) })
    await trace.close()
    expect(lines(folder).length).toBeLessThan(10)
    expect(readdirSync(stepsFolder(folder))).toHaveLength(1)
  })
})
