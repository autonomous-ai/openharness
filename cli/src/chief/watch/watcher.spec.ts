import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefAgent, Decision, Step } from '../types.js'
import type { Answers, Ask, News } from './protocol.js'
import { openTrace, stepsFolder, tellRunning } from './store.js'
import { makeSteps } from './testing/madeSteps.js'
import { openWatcher, whyOf, type Watcher } from './watcher.js'

let folder: string
let open: Watcher[]
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-watch-')); mkdirSync(stepsFolder(folder)); open = [] })
afterEach(() => { for (const one of open) one.close(); vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }) })

const day = (at: string) => join(stepsFolder(folder), `${at.slice(0, 10)}.jsonl`)
const write = (...steps: Array<Partial<Step>>) => { for (const step of steps) appendFileSync(day(step.at ?? new Date().toISOString()), `${JSON.stringify(step)}\n`) }
const watcher = async (at = folder) => { const one = openWatcher(at); open.push(one); await one.ready; return one }
const ask = async <K extends keyof Answers>(one: Watcher, question: Ask): Promise<Answers[K]> => await one.ask(question) as Answers[K]
const agent = (more: Partial<ChiefAgent> = {}): ChiefAgent => ({ id: 'a1', machine: 'm1', machineName: 'Studio', name: 'site', engine: 'Codex', folder: 'site', state: 'idle', last: 4, answered: 2, person: 2, personAt: '', at: new Date().toISOString(), ...more })
const run = (bring?: boolean, failed?: string) => ({ ms: 900, out: bring === undefined ? '' : JSON.stringify({ bring, why: 'because' }), ...(failed ? { failed } : {}) })
const state = (...agents: ChiefAgent[]) => writeFileSync(join(folder, 'state.json'), JSON.stringify({ machines: [{ id: 'm1', name: 'Studio', reachable: true }], agents }))
const now = () => new Date().toISOString()

describe('the steps', () => {
  it('lays what was added to a step over its first line, also from the next day, and tells it newest first', async () => {
    write({ id: 'a', at: '2026-12-28T23:59:50.000Z', kind: 'look', title: 'Looking at site', agent: 'a1', in: 'all it was told' }, { id: 'b', at: '2026-12-29T00:00:10.000Z', kind: 'touch', title: 'Tapped the light' })
    appendFileSync(day('2026-12-29'), `${JSON.stringify({ id: 'a', title: 'Looked at site', ms: 30_000, runs: [run(true), run(false), run(undefined, 'timeout')] })}\nnot json\n{"id":"cut`)
    const one = await watcher()
    const { steps } = await ask<'steps'>(one, { get: 'steps' })
    expect(steps.map((step) => step.id)).toEqual(['b', 'a'])
    expect(steps[1]).toMatchObject({ at: '2026-12-28T23:59:50.000Z', title: 'Looked at site', ms: 30_000, runs: [{ bring: true, why: 'because' }, { bring: false }, { failed: 'timeout' }] })
    expect(await ask(one, { get: 'step', id: 'a' })).toMatchObject({ at: '2026-12-28T23:59:50.000Z', title: 'Looked at site', in: 'all it was told' })
    expect(await ask(one, { get: 'step', id: 'gone' })).toEqual({ error: expect.any(String) })
  })

  it('finds by agent, kind, decision and every word, wherever in the step it stands, a page at a time', async () => {
    state(agent())
    for (let i = 0; i < 12; i += 1) write({ id: `s${i}`, at: `2026-12-29T10:00:${String(i + 10)}.000Z`, kind: i % 2 ? 'look' : 'message', title: `step ${i}`, agent: i < 6 ? 'a1' : 'a2', in: i === 4 ? 'It says "Größe"\nand more' : 'plain', ...(i === 3 ? { decision: 'd1' } : {}) })
    const one = await watcher()
    const ids = async (filter: object, more: object = {}) => { const { steps, more: rest } = await ask<'steps'>(one, { get: 'steps', filter, ...more }); return [steps.map((step) => step.id).join(' '), rest] }
    expect(await ids({ agent: 'a1', kinds: ['look'] })).toEqual(['s5 s3 s1', false])
    expect(await ids({ decision: 'd1' })).toEqual(['s3', false])
    expect(await ids({ words: 'MORE "größe"' })).toEqual(['s4', false])
    expect(await ids({ words: 'site step' })).toEqual(['s5 s4 s3 s2 s1 s0', false])
    expect(await ids({}, { limit: 5 })).toEqual(['s11 s10 s9 s8 s7', true])
    expect(await ids({}, { limit: 7, before: 's7' })).toEqual(['s6 s5 s4 s3 s2 s1 s0', false])
  })

  it('tells what comes and what is added as the files grow, and looks at no file while nobody follows', async () => {
    write({ id: 'a', at: now(), kind: 'look', title: 'Looking' })
    const one = await watcher()
    const told: News[] = []
    const stop = one.follow((news) => told.push(news))
    write({ id: 'a', title: 'Looked', runs: [run(true)] }, { id: 'b', at: now(), kind: 'said', title: 'Said: hello' })
    await vi.waitFor(() => expect(told.flatMap((news) => news.steps ?? []).map((step) => step.title)).toEqual(['Looked', 'Said: hello']), { timeout: 5_000 })
    stop()
    const count = told.length
    write({ id: 'c', at: now(), kind: 'said', title: 'Said: later' })
    expect((await ask<'steps'>(one, { get: 'steps' })).steps[0]?.id).toBe('c')
    expect(told).toHaveLength(count)
  })

  it('goes on by itself when the folder was away for a while, with every day that is in it', async () => {
    write({ id: 'a', at: '2026-12-26T10:00:00.000Z', kind: 'said', title: '' }, { id: 'b', at: '2026-12-27T10:00:00.000Z', kind: 'said', title: '' }, { id: 'c', at: '2026-12-28T10:00:00.000Z', kind: 'said', title: '' }, { id: 'd', at: '2026-12-29T10:00:00.000Z', kind: 'said', title: '' })
    state(agent())
    const one = await watcher()
    const told: News[] = []
    one.follow((news) => told.push(news))
    renameSync(folder, `${folder}.away`)
    await vi.waitFor(() => expect(told.at(-1)).toMatchObject({ again: true, now: { steps: 0, agents: [] } }), { timeout: 5_000 })
    const before = told.length
    renameSync(`${folder}.away`, folder)
    await vi.waitFor(() => expect(told.slice(before).some((news) => news.again && news.now?.steps === 4 && news.now.agents.length === 1)).toBe(true), { timeout: 5_000 })
    // And what comes then is told as before.
    write({ id: 'e', at: '2026-12-29T10:01:00.000Z', kind: 'said', title: '' })
    await vi.waitFor(() => expect(told.at(-1)?.steps?.map((step) => step.id)).toEqual(['e']), { timeout: 5_000 })
  })

  it('lets a day go once its file was taken out, and finds words in the rest', async () => {
    write({ id: 'a', at: '2026-12-22T10:00:00.000Z', kind: 'said', title: 'old words' }, { id: 'b', at: '2026-12-29T10:00:00.000Z', kind: 'said', title: 'new words' })
    const one = await watcher()
    const stop = one.follow(() => {})
    rmSync(day('2026-12-22'))
    // At once, before anyone noticed, and after.
    for (let i = 0; i < 2; i += 1) {
      expect((await ask<'steps'>(one, { get: 'steps', filter: { words: 'words' } })).steps.map((step) => step.id)).toEqual(['b'])
      expect(await one.ask({ get: 'step', id: 'a' })).toHaveProperty('error')
      stop()
    }
    expect((await ask<'now'>(one, { get: 'now' })).steps).toBe(1)
  })

  it('knows that Chief forgot also when it wrote again before anyone looked', async () => {
    writeFileSync(join(folder, 'book.json'), '{"me":"aaaaaaaa"}')
    write({ id: 'a', at: '2026-12-29T10:00:00.000Z', kind: 'said', title: 'what was forgotten, with a long line of it' })
    const one = await watcher()
    rmSync(stepsFolder(folder), { recursive: true })
    mkdirSync(stepsFolder(folder))
    writeFileSync(join(folder, 'book.json'), '{"me":"bbbbbbbb"}')
    write({ id: 'b', at: '2026-12-29T11:00:00.000Z', kind: 'said', title: 'new' })
    expect((await ask<'steps'>(one, { get: 'steps' })).steps.map((step) => step.id)).toEqual(['b'])
    expect(await one.ask({ get: 'step', id: 'a' })).toHaveProperty('error')
  })

  it('begins before Chief ever ran, and lets all of it go when Chief forgets', async () => {
    const none = join(folder, 'none')
    const one = await watcher(none)
    expect(await ask<'now'>(one, { get: 'now' })).toMatchObject({ chief: 'off', agents: [], steps: 0 })
    const told: News[] = []
    one.follow((news) => told.push(news))
    mkdirSync(join(none, 'steps'), { recursive: true })
    writeFileSync(join(none, 'steps', '2026-12-29.jsonl'), `${JSON.stringify({ id: 'a', at: '2026-12-29T10:00:00.000Z', kind: 'page', title: 'Wrote the page' })}\n`)
    await vi.waitFor(() => expect(told.at(-1)?.now?.steps).toBe(1), { timeout: 5_000 })
    // `harness chief forget`: the folder stays, and all in it goes.
    rmSync(join(none, 'steps'), { recursive: true })
    await vi.waitFor(() => expect(told.at(-1)).toMatchObject({ again: true, now: { steps: 0 } }), { timeout: 5_000 })
    expect(await one.ask({ get: 'step', id: 'a' })).toHaveProperty('error')
  })
})

describe('how it stands', () => {
  it('says whether Chief runs, what it looks at, how long the model takes and what waits', async () => {
    tellRunning(folder, { since: new Date(Date.now() - 60_000).toISOString(), doing: 'ready' })
    state(agent(), agent({ id: 'a2', name: 'gone one', state: 'gone' }))
    write({ id: 'a', at: now(), kind: 'look', title: 'Looking', agent: 'a1' }, { id: 'b', at: now(), kind: 'look', title: 'Looked', agent: 'a3', runs: [{ ...run(false), ms: 4_000 }, { ...run(false), ms: 9_000 }, run(undefined, 'timeout')] })
    writeFileSync(join(folder, 'decisions.jsonl'), [{ id: 'd1', t: now(), agent: 'a1', question: 'Now?' }, { id: 'd2', t: now(), agent: 'a1', question: 'Then?' }, { id: 'd2', t: now(), agent: 'a1', question: 'Then?', how: 'said' }, { id: 'd2', t: now(), agent: 'a1', question: 'Then?', how: 'moved_on' }].map((one) => JSON.stringify(one)).join('\n'))
    const stands = await ask<'now'>(await watcher(), { get: 'now' })
    expect(stands).toMatchObject({ chief: 'ready', looking: 1, model: { middle: 9_000, slowest: 9_000, calls: 2, failed: 1 }, computers: [{ name: 'Studio', reachable: true }] })
    expect(stands.waiting.map((one) => one.id)).toEqual(['d1'])
    expect(stands.agents.map((one) => [one.name, one.why.is])).toEqual([['site', 'waits']])
  })

  it('says what is under way, and what was said last with the time it took', async () => {
    const at = (back: number) => new Date(Date.now() - back).toISOString()
    tellRunning(folder, { since: at(100_000), doing: 'ready' })
    write({ id: 'old', at: at(200_000), kind: 'look', title: 'Looking', agent: 'a9' },
      { id: 'h', at: at(60_000), kind: 'heard', title: 'They said: how is it', in: 'how is it', ms: 3_000, spent: [{ what: 'They spoke', ms: 2_000 }, { what: 'Their words made out', ms: 1_000 }] },
      { id: 't', at: at(57_000), kind: 'talk', title: 'Answered', from: ['h'], ms: 2_000, runs: [{ out: 'Fine.', ms: 2_000, first: 1_500 }] },
      { id: 's', at: at(55_000), kind: 'said', title: 'Said: Fine.', in: 'Fine.', from: ['t'], ms: 3_000, spent: [{ what: 'Its voice made', ms: 800 }, { what: 'Sent to the Pro', ms: 200 }] },
      { id: 'n', at: at(50_000), kind: 'said', title: 'Not said: One more', in: 'One more', from: ['t'] },
      { id: 'l', at: at(2_000), kind: 'look', title: 'Looking', agent: 'a1' }, { id: 'm', at: at(1_000), kind: 'heard', title: 'Listening' })
    const one = await watcher()
    const stands = await ask<'now'>(one, { get: 'now' })
    expect(stands.doing.map((step) => step.id)).toEqual(['l', 'm'])
    expect(stands.exchange).toMatchObject({ heard: { words: 'how is it' }, said: { words: 'Fine.' }, took: { ms: 4_000 } })
    for (const id of ['h', 't', 's']) expect((await ask<'step'>(one, { get: 'step', id })).took?.ms).toBe(4_000)
    // What was not meant for Chief gets no answer, and is not the last thing said.
    write({ id: 'x', at: at(1_500), kind: 'heard', title: '', in: 'pass the salt', code: ['not meant for Chief'] })
    expect((await ask<'now'>(one, { get: 'now' })).exchange?.said?.words).toBe('Fine.')
    // They go on: the words are there, and no answer yet.
    write({ id: 'm', title: 'They said: and now', in: 'and now', ms: 900 })
    expect((await ask<'now'>(one, { get: 'now' })).exchange).toEqual({ heard: expect.objectContaining({ id: 'm', words: 'and now' }) })
  })

  it('knows that a Chief that was killed runs no more', async () => {
    writeFileSync(join(folder, 'running.json'), JSON.stringify({ pid: 2 ** 22 + 12_345, since: now(), doing: 'ready' }))
    expect((await ask<'now'>(await watcher(), { get: 'now' })).chief).toBe('off')
  })
})

describe('events', () => {
  const at = (n: number) => `2026-12-29T10:00:${String(n + 10)}.000Z`
  it('come a page at a time, newest first, by agent, by every word wherever in them it stands, and those that reached the person', async () => {
    state(agent(), agent({ id: 'a2', name: 'docs' }))
    write({ id: 'm1', at: at(0), kind: 'message', title: '', agent: 'a1', in: '#1 agent: The camera is ready.' }, { id: 'm2', at: at(1), kind: 'message', title: '', agent: 'a2', in: '#1 agent: Done.' },
      { id: 'l1', at: at(2), kind: 'look', title: '', agent: 'a1', from: ['m1'], in: 'about prices', ms: 1, runs: [run(false)] }, { id: 'h', at: at(3), kind: 'heard', title: '', in: 'what is new', ms: 1 }, { id: 's', at: at(4), kind: 'said', title: '', in: 'Two are done.', from: ['h'], ms: 1 })
    const one = await watcher()
    const ids = async (more: object = {}) => { const { events, more: rest } = await ask<'events'>(one, { get: 'events', ...more }); return [events.map((event) => event.id).join(' '), rest] }
    expect(await ids()).toEqual(['h m2 m1', false])
    expect(await ids({ limit: 1 })).toEqual(['h', true])
    expect(await ids({ before: 'h', limit: 1 })).toEqual(['m2', true])
    expect(await ids({ agent: 'a1' })).toEqual(['m1', false])
    expect(await ids({ words: 'CAMERA prices' })).toEqual(['m1', false])
    expect(await ids({ only: 'you' })).toEqual(['h', false])
    expect(await ask<'event'>(one, { get: 'event', id: 'l1' })).toMatchObject({ event: { id: 'm1', in: { name: 'site', text: 'The camera is ready.' } }, steps: [{ id: 'm1' }, { id: 'l1', in: 'about prices', runs: [{ out: expect.stringContaining('because') }] }] })
    expect(await one.ask({ get: 'event', id: 'none' })).toHaveProperty('error')
  })

  it('are told whole as they are new and as they change, also when one is given up', async () => {
    tellRunning(folder, { since: new Date(Date.now() - 60_000).toISOString(), doing: 'ready' })
    state(agent())
    write({ id: 'm', at: now(), kind: 'message', title: '', agent: 'a1', in: '#1 agent: Done.' })
    const one = await watcher(), told: News[] = []
    one.follow((news) => told.push(news))
    const last = () => told.flatMap((news) => news.events ?? []).filter((event) => event.id === 'm').at(-1)
    write({ id: 'l', at: now(), kind: 'look', title: 'Looking', agent: 'a1', from: ['m'] })
    await vi.waitFor(() => expect(last()).toMatchObject({ now: 'thinking', did: [] }), { timeout: 5_000 })
    write({ id: 'l', ms: 900, runs: [run(false)] })
    await vi.waitFor(() => expect(last()).toMatchObject({ thoughts: [{ text: 'Because.' }], did: [{ what: 'nothing' }] }), { timeout: 5_000 })
    expect(last()).not.toHaveProperty('now')
    write({ id: 'l2', at: now(), kind: 'look', title: 'Looking', agent: 'a1', from: ['m'] })
    await vi.waitFor(() => expect(last()?.now).toBe('thinking'), { timeout: 5_000 })
    // Chief is killed in it.
    tellRunning(folder, null)
    await vi.waitFor(() => expect(last()).not.toHaveProperty('now'), { timeout: 8_000 })
    await one.ask({ mark: { step: 'l', right: false } })
    await vi.waitFor(() => expect(last()?.mark?.right).toBe(false), { timeout: 5_000 })
  })
})

it('tells the last event of a talk again as the talk ends', async () => {
  write({ id: 'c', at: now(), kind: 'conversation', title: '', began: 'person', code: ['they tapped'] }, { id: 'h', at: now(), kind: 'heard', title: '', in: 'bye', ms: 1, talk: 'c' })
  const one = await watcher(), told: News[] = []
  one.follow((news) => told.push(news))
  write({ id: 'c', ended: 'goodbye', ms: 900 })
  await vi.waitFor(() => expect(told.flatMap((news) => news.events ?? []).at(-1)).toMatchObject({ id: 'h', talkBegan: 'you', talkEnds: 'goodbye' }), { timeout: 5_000 })
})

it('tells the words of a thought while it is written, once its step is read, and none after it landed', async () => {
  tellRunning(folder, { since: new Date(Date.now() - 60_000).toISOString(), doing: 'ready' })
  const one = await watcher(), told: News[] = [], stop = one.follow((news) => told.push(news))
  const trace = openTrace(folder, () => {})
  await vi.waitFor(() => expect(trace.words!('any')).toBeTypeOf('function'))
  const m = trace({ kind: 'message', title: '', agent: 'a1', in: '#1 agent: Done.' }), l = trace({ kind: 'look', title: 'Looking', agent: 'a1', from: [m], in: 'x' })
  const tell = trace.words!(l, 1)!
  let soFar = ''
  await vi.waitFor(() => { tell(soFar += 'hm '); expect(told.flatMap((news) => news.words ?? []).at(-1)).toMatchObject({ event: m, step: l, run: 1, text: expect.stringMatching(/^hm /) }) }, { timeout: 5_000 })
  trace({ id: l, ms: 900, runs: [run(false)] })
  await vi.waitFor(() => expect(told.flatMap((news) => news.events ?? []).at(-1)?.did[0]?.what).toBe('nothing'), { timeout: 5_000 })
  const count = told.filter((news) => news.words).length
  tell('late words')
  await new Promise((done) => setTimeout(done, 700))
  expect(told.filter((news) => news.words)).toHaveLength(count)
  stop()
  await vi.waitFor(() => expect(trace.words!('any')).toBeUndefined())
  await trace.close()
})

describe('the list and the talk', () => {
  it('has what waits in the Pro\'s order, then what it was not sent, with why no talk was begun', async () => {
    writeFileSync(join(folder, 'decisions.jsonl'), ['d1', 'd2', 'd3'].map((id, i) => JSON.stringify({ id, t: `2026-12-29T10:00:0${i}.000Z`, agent: 'a1', question: `${id}?` })).join('\n'))
    writeFileSync(join(folder, 'list.json'), JSON.stringify({ at: now(), rows: [{ id: 'd3', topic: 'Camera prices', agent: 'a1', why: 'a time is near' }, { id: 'gone', topic: 'x', agent: 'a1', why: '' }, { id: 'd2', topic: 'Lamp arm', agent: 'a1', why: 'newer' }] }))
    write({ id: 'h', at: now(), kind: 'held', title: '', decision: 'd3', code: ['they were talking'] })
    const one = await watcher()
    expect((await ask<'now'>(one, { get: 'now' })).waiting.map(({ id, topic, why, held }) => [id, topic, why, held?.why])).toEqual([['d3', 'Camera prices', 'a time is near', 'they were talking'], ['d2', 'Lamp arm', 'newer', undefined], ['d1', undefined, undefined, undefined]])
    write({ id: 'h', code: ['they were talking', 'within 60 s of a talk'] })
    writeFileSync(join(folder, 'list.json'), 'not json')
    const stands = await ask<'now'>(one, { get: 'now' })
    expect(stands.waiting.map((each) => each.id)).toEqual(['d1', 'd2', 'd3'])
    expect(stands.waiting[2]!.held?.why).toBe('within 60 s of a talk')
  })

  it('knows a talk that is on, not one a Chief before this left open', async () => {
    const at = (back: number) => new Date(Date.now() - back).toISOString()
    write({ id: 'c1', at: at(90_000), kind: 'conversation', title: '', began: 'person', code: ['One tap.'] }, { id: 's1', at: at(80_000), kind: 'said', title: '', in: 'Yes.', talk: 'c1' })
    tellRunning(folder, { since: at(85_000), doing: 'ready' })
    const one = await watcher()
    expect((await ask<'now'>(one, { get: 'now' })).talk?.id).toBe('c1')
    expect(await ask<'talk'>(one, { get: 'talk', id: 'c1' })).toMatchObject({ talk: { began: 'person' }, why: ['One tap.'], steps: [{ id: 's1', words: 'Yes.' }] })
    expect(await one.ask({ get: 'talk', id: 's1' })).toHaveProperty('error')
    write({ id: 'c1', ended: 'silence', ms: 30_000 })
    expect((await ask<'now'>(one, { get: 'now' })).talk).toBeUndefined()
    tellRunning(folder, { since: at(1_000), doing: 'ready' })
    write({ id: 'c2', at: at(60_000), kind: 'conversation', title: '' })
    expect((await ask<'now'>(one, { get: 'now' })).talk).toBeUndefined()
  })
})

describe('why not', () => {
  const look = (runs: Array<ReturnType<typeof run>> | undefined, more = {}) => ({ id: 'l', at: now(), kind: 'look' as const, title: '', runs: runs?.map(({ ms, out, ...rest }) => ({ ms, ...rest, ...(out ? { bring: (JSON.parse(out) as { bring: boolean }).bring } : {}) })), ...more })
  it.each<[string, Partial<ChiefAgent>, ReturnType<typeof look> | undefined, Partial<Decision> | undefined, string, RegExp]>([
    ['with the person', {}, look([run(true)]), { question: 'Now?' }, 'waits', /Now\?/],
    ['put off', {}, look([run(true)]), { question: 'Now?', how: 'later', until: '2999-01-01T00:00:00.000Z' }, 'later', /Now\?/],
    ['put off until a while ago', {}, look([run(true)]), { question: 'Now?', how: 'later', until: '2026-01-01T00:00:00.000Z' }, 'waits', /Now\?/],
    ['under way', {}, look(undefined), undefined, 'looking', /looking at it now/],
    ['left by all', {}, look([run(false), run(false), run(false)]), undefined, 'left', /None of 3/],
    ['left by two', {}, look([run(false), run(true), run(false)]), undefined, 'left', /Only 1 of 3/],
    ['agreed and not open', {}, look([run(true), run(true), run(false)], { code: 'The same is open.' }), undefined, 'held', /2 of 3.*The same is open/],
    ['no answer', {}, look([run(undefined, 'timeout')]), undefined, 'fault', /timeout/],
    ['at work', { state: 'working' }, undefined, undefined, 'working', /at work/],
    ['answered by the person', { answered: 5, person: 5 }, undefined, undefined, 'answered', /You wrote/],
    ['answered by another', { answered: 5 }, undefined, undefined, 'answered', /Another agent/],
    ['never looked at', {}, undefined, undefined, 'unseen', /has not looked at it/],
    ['changed since', {}, look([run(false)], { at: '2026-12-01T00:00:00.000Z' }), undefined, 'unseen', /since it last changed/],
    ['silent', { last: 0, answered: 0 }, undefined, undefined, 'unseen', /nothing yet/],
  ])('%s', (_, its, looked, waits, is, text) => {
    expect(whyOf(agent(its), looked, waits as Decision | undefined, true)).toMatchObject({ is, text: expect.stringMatching(text) })
  })

  it('says what became of one the looks agreed on, once that is written', () => {
    const became = { id: 'd', at: new Date(Date.now() + 1_000).toISOString(), kind: 'decision' as const, title: 'Not opened: the same is open for shop' }
    expect(whyOf(agent(), look([run(true), run(true)], { code: 'It opens.' }), undefined, true, became).text).toBe('2 of 2 looks would bring it. Not opened: the same is open for shop')
  })

  it('brings the agent\'s own last words and the look at them', async () => {
    const made = makeSteps({ count: 40, folder })
    const its = made.steps.findLast((step) => step.kind === 'look')!.agent!
    const why = await ask<'why'>(await watcher(), { get: 'why', agent: its })
    expect(why.agent.id).toBe(its)
    expect(why.message?.text).toBe(made.steps.findLast((step) => step.kind === 'message' && step.agent === its)!.in)
    expect(why.look?.runs).toHaveLength(3)
  })
})

describe('a story', () => {
  it('goes from the agent\'s message through all that came of it to what the agent did, and to no other agent', async () => {
    const at = (n: number) => `2026-12-29T10:00:${String(n + 10)}.000Z`
    write({ id: 'm', at: at(0), kind: 'message', title: '', agent: 'a1' }, { id: 'mx', at: at(0), kind: 'message', title: '', agent: 'a2' },
      { id: 'l', at: at(1), kind: 'look', title: '', agent: 'a1', from: ['m'] }, { id: 'lx', at: at(1), kind: 'look', title: '', agent: 'a2', from: ['mx'] },
      { id: 't', at: at(2), kind: 'think', title: '', from: ['l', 'lx'] }, { id: 'd', at: at(3), kind: 'decision', title: '', agent: 'a1', decision: 'd1', from: ['l', 't'] },
      { id: 'h', at: at(4), kind: 'heard', title: '', decision: 'd1' }, { id: 'k', at: at(5), kind: 'talk', title: '', from: ['h'], decision: 'd1' }, { id: 's', at: at(6), kind: 'sent', title: '', agent: 'a1', decision: 'd1', from: ['k'] },
      { id: 'y', at: at(7), kind: 'said', title: '', from: ['k'] }, { id: 'm2', at: at(8), kind: 'message', title: '', agent: 'a1' }, { id: 'm3', at: at(9), kind: 'message', title: '', agent: 'a1' })
    writeFileSync(join(folder, 'decisions.jsonl'), `${JSON.stringify({ id: 'd1', agent: 'a1', question: 'Now?' })}\n`)
    const one = await watcher()
    const story = await ask<'story'>(one, { get: 'story', of: 'd1' })
    expect(story.steps.map((step) => step.id)).toEqual(['m', 'l', 't', 'd', 'h', 'k', 's', 'y', 'm2'])
    expect(story.decision?.question).toBe('Now?')
    expect(await one.ask({ get: 'story', of: 'k' })).toEqual(story)
    expect((await ask<'story'>(one, { get: 'story', of: 'lx' })).steps.map((step) => step.id)).toEqual(['mx', 'lx', 't'])
  })
})

describe('marks', () => {
  it('keeps the step with the mark, the last word on it counts, and it outlives the step', async () => {
    write({ id: 'l', at: now(), kind: 'look', title: 'Looked', agent: 'a1', in: 'told', prompt: 'think-look', runs: [run(true), run(true), run(false)] }, { id: 'd', at: now(), kind: 'decision', title: 'Opened d1', decision: 'd1', from: ['l'] })
    writeFileSync(join(folder, 'decisions.jsonl'), `${JSON.stringify({ id: 'd1', t: now(), kind: 'ship', agent: 'a1', question: 'Now?', options: ['Yes', 'No'], facts: [], spoken: 'Now?', pick: 0, call: 1 })}\n`)
    let one = await watcher()
    for (const right of [true, false]) expect(await one.ask({ mark: { step: 'l', right, note: right ? '' : ' it was settled, password=hunter2pass1 ' } })).toEqual({ ok: true })
    await one.ask({ mark: { step: 'd', right: false } })
    expect((await ask<'steps'>(one, { get: 'steps' })).steps.find((step) => step.id === 'l')?.mark).toMatchObject({ right: false, note: expect.stringMatching(/^it was settled, password=\[secret\]$/), cause: { by: 'code' } })
    rmSync(stepsFolder(folder), { recursive: true })
    one = await watcher()
    expect(await ask<'marks'>(one, { get: 'marks' })).toMatchObject([{ step: 'd', right: false }, { step: 'l', right: false, brief: { title: 'Looked' } }])
    expect(await ask(one, { get: 'step', id: 'l' })).toMatchObject({ in: 'told', mark: { right: false } })
    const cases = await ask<'cases'>(one, { get: 'cases' })
    expect(cases.find((each) => each.step === 'l')).toMatchObject({ kind: 'look', in: 'told', prompt: 'think-look', brought: true, bring: false, right: false, note: expect.not.stringContaining('hunter2') })
    expect(cases.find((each) => each.step === 'l')!.outs).toHaveLength(3)
    expect(cases.find((each) => each.step === 'd')).toMatchObject({ kind: 'decision', in: 'told', brought: true, bring: false, decision: { id: 'd1', call: 1 } })
    expect(await one.ask({ mark: { step: 'none', right: true } })).toHaveProperty('error')
    expect(readFileSync(join(folder, 'marks.jsonl'), 'utf8').trim().split('\n')).toHaveLength(3)
  })
})
