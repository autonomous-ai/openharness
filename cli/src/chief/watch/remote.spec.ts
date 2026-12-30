import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Answers, News, Watched } from './protocol.js'
import { createWatchDesk, dropElsewhere, findChief, watchElsewhere, whereOf, type Elsewhere } from './remote.js'
import { openTrace, tellRunning } from './store.js'
import { makeSteps, type Made } from './testing/madeSteps.js'

let made: Made
let desk: ReturnType<typeof createWatchDesk>
let there: Watched | undefined
let isOn: boolean
const line = (): Elsewhere => ({ name: 'Studio', close() {}, async ask(payload) {
  if (!isOn) throw Object.assign(new Error('gone'), { code: 'DISCONNECTED' })
  // As the wire carries it.
  return JSON.parse(JSON.stringify(await desk.heard((JSON.parse(JSON.stringify(payload)) as { chief: { watch: unknown } }).chief.watch))) as Record<string, unknown>
} })
beforeEach(() => { made = makeSteps({ count: 60, folder: mkdtempSync(join(tmpdir(), 'chief-there-')) }); desk = createWatchDesk(() => made.folder, () => {}); isOn = true })
afterEach(() => { there?.close(); desk.close(); rmSync(made.folder, { recursive: true, force: true }) })
const append = (step: object) => appendFileSync(join(made.folder, 'steps', `${new Date().toISOString().slice(0, 10)}.jsonl`), `${JSON.stringify(step)}\n`)

it('shows Chief on another computer as here: what is asked, what comes, and a mark that is kept there', async () => {
  there = watchElsewhere(line())
  const { events } = await there.ask({ get: 'events' }) as Answers['events']
  expect(events.map((event) => event.id)).toContain(made.steps.findLast((step) => step.kind === 'message')!.id)
  const told: News[] = []
  there.follow((news) => told.push(news))
  await vi.waitFor(() => expect(told.at(-1)?.now).toMatchObject({ chief: 'ready', on: 'Studio' }))
  append({ id: 'new', at: new Date().toISOString(), kind: 'said', title: 'Said: hello' })
  await vi.waitFor(() => expect(told.flatMap((news) => news.steps ?? []).map((step) => step.id)).toContain('new'), { timeout: 8_000 })
  // Events and the words of a thought come the same way.
  expect(told.flatMap((news) => news.events ?? []).at(-1)).toMatchObject({ did: [{ what: 'said', text: 'hello' }] })
  const trace = openTrace(made.folder, () => {}), look = trace({ kind: 'look', title: 'Looking', agent: 'agent-1', in: 'x' })
  let soFar = ''
  await vi.waitFor(() => { trace.words!(look)!(soFar += 'hm '); expect(told.flatMap((news) => news.words ?? []).at(-1)).toMatchObject({ step: look, text: expect.stringMatching(/^hm /) }) }, { timeout: 8_000, interval: 300 })
  await trace.close()
  await there.ask({ mark: { step: 'new', right: false, note: 'too long' } })
  expect(await there.ask({ get: 'marks' })).toMatchObject([{ step: 'new', note: 'too long' }])
  expect(await there.ask({ get: 'known' })).toMatchObject({ calls: 0, other: [] })
})

it('says that the computer does not answer, and asks for all of it again once it does', async () => {
  const said: string[] = []
  there = watchElsewhere(line(), (one) => said.push(one))
  const told: News[] = []
  isOn = false
  there.follow((news) => told.push(news))
  await vi.waitFor(() => expect(told.at(-1)?.now).toMatchObject({ chief: 'away', on: 'Studio' }))
  expect(await there.ask({ get: 'marks' })).toEqual({ error: 'Studio does not answer.' })
  isOn = true
  await vi.waitFor(() => expect(told.at(-1)).toMatchObject({ again: true, now: { chief: 'ready' } }), { timeout: 5_000 })
  expect(said).toHaveLength(1)
})

it('answers nothing it does not know', async () => {
  for (const wrong of [null, 'now', {}, { ask: { get: 'file' } }, { since: 'x' }]) expect(await desk.heard(wrong)).toEqual({ ok: false, error: 'BAD_REQUEST' })
  const none = createWatchDesk(() => null, () => {})
  expect(await none.heard({ ask: { get: 'marks' } })).toEqual({ ok: false, error: 'NO_CHIEF' })
  expect(await none.heard({ find: true })).toEqual({ ok: true, runs: false, wrote: 0 })
})

it('finds the computer whose Chief wrote last, past one that is off, old or without one, and lets the others go', async () => {
  const closed: string[] = []
  const answers: Record<string, () => Promise<Record<string, unknown>>> = {
    old: async () => ({ error: 'BAD_REQUEST' }), off: async () => { throw new Error('off') }, none: async () => ({ ok: true, runs: false, wrote: 9e15 }),
    rests: async () => ({ ok: true, runs: true, wrote: 1_000 }), thinks: async () => ({ ok: true, runs: true, wrote: 2_000 }),
  }
  const found = { computers: async () => Object.keys(answers).map((id) => ({ id, name: id })), open: async (id: string) => ({ ask: answers[id]!, close: () => { closed.push(id) } }) }
  expect((await findChief({ runs: false, wrote: 0 }, found))?.name).toBe('thinks')
  expect(closed.sort()).toEqual(['none', 'off', 'old', 'rests'])
  expect(await findChief({ runs: true, wrote: 3_000 }, found)).toBeNull()
  expect(await findChief({ runs: false, wrote: 0 }, { ...found, computers: async () => { throw new Error('no daemon') } })).toBeNull()
  expect((await whereOf(made.folder)).wrote).toBeGreaterThan(0)
  tellRunning(made.folder, null)
  expect(await whereOf(made.folder)).toEqual({ runs: false, wrote: 0 })
})

it('is found with no steps kept, by its last look, and keeps them from then on, at each computer that is asked; off ends it and deletes them', async () => {
  const steps = join(made.folder, 'steps')
  rmSync(steps, { recursive: true })
  writeFileSync(join(made.folder, 'looks.json'), '{}')
  const found = await desk.heard({ find: true })
  expect(found).toMatchObject({ ok: true, runs: true })
  expect(found.wrote).toBeGreaterThan(0)
  expect(existsSync(steps)).toBe(true)
  expect(await desk.heard({ off: true })).toEqual({ ok: true })
  expect(existsSync(steps)).toBe(false)
  // A page that is open there asks on, and brings back nothing.
  expect(await desk.heard({ ask: { get: 'marks' } })).toMatchObject({ ok: true })
  expect(existsSync(steps)).toBe(false)
})

it('off is said to each computer of theirs, and tells which did not hear it', async () => {
  const closed: string[] = [], asked: unknown[] = []
  const answers: Record<string, () => Promise<Record<string, unknown>>> = { one: async () => ({ ok: true }), old: async () => ({ ok: false, error: 'BAD_REQUEST' }), breaks: async () => { throw new Error('off') } }
  const found = {
    computers: async () => [...Object.keys(answers), 'away'].map((id) => ({ id, name: id })),
    open: async (id: string) => { if (id === 'away') throw new Error('away'); return { ask: async (payload: unknown) => { asked.push(payload); return answers[id]!() }, close: () => { closed.push(id) } } },
  }
  expect(await dropElsewhere(found)).toEqual(['old', 'breaks', 'away'])
  expect([asked, closed.sort()]).toEqual([Array(3).fill({ chief: { watch: { off: true } } }), ['breaks', 'old', 'one']])
})
