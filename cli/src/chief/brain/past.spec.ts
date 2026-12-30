import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PACE } from '../listen/computer.js'
import { FakeComputer, type FakeAgent } from '../listen/testing/fakeHarness.js'
import { createReader } from '../listen/reader.js'
import { Book } from '../shared/book.js'
import type { Decision, Reader, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { AT_ONCE, ENOUGH, leaves, LOOKED_MOST, openPast, PASS, pastId, type Past } from './past.js'
import { prompt } from './prompts.js'
import { holdLooks, reason, underWay, type LookAccess } from './reason.js'
import { known, nearest } from './recall.js'

/**
 * A made-up month of somebody who had no Chief: two computers, what the person typed to their agents, and what others wrote to
 * them. Listen's own reader, Harness's own search index and the store are real; the model is not.
 */
const DAY = 86_400_000
const NOW = Date.parse('2026-12-29T09:00:00.000Z')

let folder: string
let here: FakeComputer
let other: FakeComputer
let reader: Reader | undefined
let decisions: Decisions | undefined
let past: Past | undefined
let server: Server
let access: LookAccess
/** What the model was asked, in order, and those that wait for its answer. */
let asked: Array<{ system: string; text: string }>
/** And for one word. */
let words: Array<{ system: string; text: string }>, noWord: boolean
let waiting: Array<{ text: string; answer(): void; response: ServerResponse }>
let most: number
/** Whether each answer is held until it is let go. */
let isHeld: boolean
let says: (system: string, text: string) => string | number
let steps: Array<Partial<Step>>
/** How fast the model is, by the one measure there is of it (watch/pace.ts). */
let pace: ReturnType<NonNullable<Trace['pace']>>
let logs: string[]
let changed: Decision[]

const ASK = prompt('past-ask'), WHICH = prompt('past-which')
const firsts = () => asked.filter(({ system }) => system === ASK).map(({ text }) => text)
const seconds = () => asked.filter(({ system }) => system === WHICH).map(({ text }) => text)
const until = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: 8_000, interval: 3 })
const isOver = () => until(() => { expect(JSON.parse(readFileSync(join(folder, 'past.json'), 'utf8'))).toMatchObject({ pass: PASS, isOver: true }) })

/** The model reads as well as one can. Of "part 7" it asks which way; of the answer it says which that was. */
const reads = (system: string, text: string): string => {
  const part = /part (\d+)/i.exec(text)?.[1]
  if (system === ASK) return part ? JSON.stringify({ question: `Which way for part ${part}?`, options: ['Way one', 'Way two'], facts: [`Part ${part} is ready`], spoken: `Part ${part} is ready. Way one or way two?`, kind: 'design', routine: /routine/.test(text) }) : '{"routine": true}'
  const answer = text.split('The owner answered:')[1]!
  return JSON.stringify({ call: /way one/i.test(answer) ? 0 : /way two/i.test(answer) ? 1 : null, reason: /because (.*)/i.exec(answer)?.[1] ?? 'it is the better one for the business' })
}

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'chief-past-'))
  writeFileSync(join(folder, 'book.json'), JSON.stringify({ me: 'aaaaaaaa' }))
  here = new FakeComputer('here')
  other = new FakeComputer('other')
  other.watches = false
  reader = decisions = past = undefined
  asked = []
  words = []
  noWord = false
  waiting = []
  steps = []
  logs = []
  changed = []
  most = 0
  pace = 'usual'
  isHeld = false
  says = reads
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      const { system, messages, thinking } = JSON.parse(body) as { system: string; messages: Array<{ content: string }>; thinking: { budget_tokens: number } }
      // One word: what the agent itself proposes. Of every third part it proposes the second way.
      if (request.url!.endsWith('/chat/completions')) {
        const [{ content: prompted }, { content: put }] = messages as [{ content: string }, { content: string }]
        words.push({ system: prompted, text: put })
        const letter = Number(/part (\d+)/i.exec(put)?.[1]) % 3 ? '0' : 'B'
        return response.writeHead(noWord ? 500 : 200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: letter, logprob: -0.01 }] }] } }] }))
      }
      expect(thinking.budget_tokens).toBeGreaterThanOrEqual(1_024)
      const text = messages[0]!.content
      asked.push({ system, text })
      const one = {
        text, response,
        answer: () => {
          waiting = waiting.filter((other) => other !== one)
          const said = says(system, text)
          response.writeHead(typeof said === 'number' ? said : 200, { 'content-type': 'application/json' }).end(JSON.stringify({ content: [{ type: 'text', text: said }] }))
        },
      }
      waiting.push(one)
      most = Math.max(most, waiting.length)
      response.on('close', () => { waiting = waiting.filter((other) => other !== one) })
      if (!isHeld) setImmediate(one.answer)
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  access = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k' }
})
afterEach(async () => {
  await stop()
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
  rmSync(folder, { recursive: true, force: true })
})

/** The agent ends its turn on a question, [days] ago, and the next words to it are [answer]. */
function ends(on: FakeComputer, agent: FakeAgent, days: number, part: number, answer: string): void {
  on.now = NOW - days * DAY
  on.prompt(agent, `Go on with part ${part}`)
  on.say(agent, `I looked at both. Part ${part} is ready. Way one or way two for it?`)
  on.now += 60_000
  on.prompt(agent, answer)
  on.say(agent, 'Done, and nothing else is open.')
}

/** Twelve calls of theirs on two computers, and all that is none. Returns the parts they decided, the newest first. */
function month(answer = (part: number) => `way ${part % 2 ? 'one' : 'two'}, because the canary sings ${part}`): number[] {
  const shop = here.agent('Shop'), site = here.agent('Site'), old = here.agent('Old', { status: 'stopped' }), docs = other.agent('Docs')
  for (const [agent, on, days, part] of [[old, here, 28, 1], [old, here, 27, 2], [shop, here, 20, 3], [docs, other, 19, 4], [site, here, 12, 5], [docs, other, 11, 6], [shop, here, 9, 7], [site, here, 7, 8], [docs, other, 5, 9], [shop, here, 4, 10], [docs, other, 3, 11], [site, here, 2, 12]] as Array<[FakeAgent, FakeComputer, number, number]>) ends(on, agent, days, part, answer(part))
  // None of these is a call of theirs, or one that takes an option.
  const none = here.agent('None')
  ends(here, none, 40, 90, 'way one, forty days ago')
  ends(here, none, 6, 91, 'neither, make it round')
  ends(here, none, 6, 92, '[m1234567 from Lead · Claude Code · Desk] way one')
  for (const [days, part] of [[5.5, 93], [4.5, 94], [3.5, 95]] as const) ends(here, none, days, part, 'way one, and this is what a schedule says to it every single morning')
  here.now = NOW - 3 * DAY
  here.prompt(none, 'Write the report')
  here.say(none, 'The report is written, 12 pages.')
  here.prompt(none, 'way two is what I would have said about part 89')
  here.say(none, 'Fine.')
  ends(here, here.agent('Nobody knows whose'), 3, 97, 'way one')
  ends(here, here.agent('Guest', { project: { cwd: '/Users/HarnessGuests/hg_0123456789ab/work' } }), 3, 96, 'way one')
  // A guest invited with Can control answered this one while it held control of the person's agent.
  const shared = other.agent('Shared')
  ends(other, shared, 8, 98, 'way one')
  other.shares.set(shared.id, [{ id: 'g1', permission: 'write', spans: [{ at: NOW - 8 * DAY, until: NOW - 8 * DAY + 5 * 60_000 }] }])
  here.now = other.now = NOW
  return [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
}

const trace: Trace = Object.assign((step: Partial<Step>) => { steps.push(step); return 's' }, {}) as Trace
async function start({ againMs, quietMs = 1 }: { againMs?: number; quietMs?: number } = {}): Promise<void> {
  const book = new Book(folder)
  reader = await createReader({ folder, log: (line) => logs.push(line) }, {
    where: { port: 1, dataDir: folder, machineId: 'here' },
    open: async (_where, machineId, told) => (machineId === 'here' ? here : other).open(told),
    computers: async () => [{ id: 'here', name: 'Desk', isOn: true }, { id: 'other', name: 'Laptop', isOn: true }],
    roster: () => ({ knows: (id) => !id.includes('Nobody'), isGuest: () => false, isProgram: () => false, controlled: () => false, clouds: () => new Set<string>(), close: () => {} }),
    starterOf: () => undefined, now: () => NOW, pace: { ...PACE, look: 15, list: 40, soon: 1, settle: 10, retry: 5, most: 40, gone: 60_000, answer: 500 }, listMs: 50, listAfterFallMs: [0, 20],
  })
  decisions = await openDecisions({ book, reader, model: 'm', log: (line) => logs.push(line), now: () => NOW, changed: (now) => changed.push(now) })
  await until(() => { expect(reader!.machines().filter(({ reachable }) => reachable)).toHaveLength([here, other].filter(({ isOn }) => isOn).length) })
  past = openPast({ book, reader, decisions, access, log: (line) => logs.push(line), trace, pace: () => pace, now: () => NOW, quietMs, ...(againMs !== undefined && { againMs }) })
}
async function stop(): Promise<void> {
  await past?.close()
  decisions?.stop()
  await reader?.close()
  past = decisions = reader = undefined
}
const partOf = (d: Decision): number => Number(/part (\d+)/.exec(d.question)![1])
const kept = (): { looked: number; of: number; isOver?: true } => JSON.parse(readFileSync(join(folder, 'past.json'), 'utf8')) as { looked: number; of: number }
const parts = (): number[] => decisions!.past().sort((a, b) => b.t.localeCompare(a.t)).map(partOf)

describe('Chief\'s first day', () => {
  it('finds what they decided by typing in the month before, on each computer, and nothing that others wrote', async () => {
    const theirs = month()
    await start()
    await isOver()
    expect(parts()).toEqual(theirs)
    const one = decisions!.past().find((d) => partOf(d) === 7)!
    expect(one).toMatchObject({ imported: true, how: 'typed', kind: 'design', machine: 'here', agent: 'here-Shop', options: ['Way one', 'Way two'], call: 0, words: 'way one, because the canary sings 7', reason: 'the canary sings 7', pick: -1 })
    expect(one.called).toBe(one.t)
    // The newest first, so that what is cut short has the newest.
    expect(firsts().map((text) => Number(/part (\d+) is ready/i.exec(text)![1])).slice(0, 3).sort()).toEqual([10, 11, 12])
    // The one that chose neither was asked about, and is not kept. Of the others nothing was asked.
    const all = asked.map(({ text }) => text).join('\n')
    expect(all).toContain('Part 91')
    for (const part of [90, 92, 93, 94, 95, 96, 97, 98]) expect(all).not.toContain(`Part ${part} `)
    expect(all).not.toContain('part 89')
  })

  it('writes each question from what stood before the answer, whatever the answer was', async () => {
    month()
    await start()
    await isOver()
    const [told, kept] = [firsts().sort(), decisions!.past().map(({ id, question, options, facts, spoken, kind }) => ({ id, question, options, facts, spoken, kind }))]
    expect(told).toHaveLength(13)
    for (const text of told) expect(text).not.toMatch(/canary|because|answered|nothing else is open/i)
    expect(seconds().every((text) => text.includes('The owner answered:'))).toBe(true)

    // The same month with every answer the other way round: not a letter of what the questions were written from is another.
    await stop()
    rmSync(folder, { recursive: true, force: true })
    folder = mkdtempSync(join(tmpdir(), 'chief-past-'))
    writeFileSync(join(folder, 'book.json'), JSON.stringify({ me: 'aaaaaaaa' }))
    here = new FakeComputer('here')
    other = new FakeComputer('other')
    asked = []
    month((part) => `way ${part % 2 ? 'two' : 'one'}`)
    await start()
    await isOver()
    expect(firsts().sort()).toEqual(told)
    expect(decisions!.past().map(({ id, question, options, facts, spoken, kind }) => ({ id, question, options, facts, spoken, kind })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(kept.sort((a, b) => a.id.localeCompare(b.id)))
    expect(decisions!.past().find((d) => partOf(d) === 7)!.call).toBe(1)
  })

  it('has what the agent itself proposed, asked of those that are kept, by who was not shown the answer', async () => {
    const shop = here.agent('Shop')
    for (const part of [1, 2, 3]) ends(here, shop, 10 - part, part, part === 2 ? 'what is the difference?' : 'way one, because the canary sings')
    await start()
    await isOver()
    const kept = decisions!.past()
    expect(kept.map((d) => [partOf(d), d.proposed]).sort()).toEqual([[1, -1], [3, 1]])
    expect(words).toHaveLength(2)
    for (const { system, text } of words) {
      expect(system).toBe(prompt('think-proposes'))
      expect(text).toMatch(/Way one or way two for it\?/)
      expect(text).not.toMatch(/canary/)
    }
  })
  it('and is kept without it where the model gives no word', async () => {
    noWord = true
    says = (system, text) => (system === prompt('think-proposes') ? 500 : reads(system, text))
    ends(here, here.agent('Shop'), 5, 3, 'way one')
    await start()
    await isOver()
    expect(decisions!.past()).toHaveLength(1)
    expect(decisions!.past()[0]).not.toHaveProperty('proposed')
  })

  it('is once: a second start asks nothing', async () => {
    month()
    await start()
    await isOver()
    const before = asked.length, had = parts()
    await stop()
    const read = here.asked('session_tail').length
    await start()
    await past!.close()
    expect(asked).toHaveLength(before)
    expect(parts()).toEqual(had)
    // Nor is anything read for it, or told again.
    expect(here.asked('session_tail')).toHaveLength(read)
    expect(steps).toHaveLength(1)
  })

  it.each([['in its turn', false], ['with the newest still under way', true]])('goes on after a restart in the middle, stopped %s, and asks about none again that was done', async (_, isFirstHeld) => {
    const theirs = month()
    isHeld = true
    await start()
    // The other one works on past what is held: seven of theirs, and the one between them that chose neither.
    const free = () => waiting.filter(({ text }) => !isFirstHeld || !/Part 12 is/.test(text))
    while (decisions!.past().length < 7) { await until(() => { expect(free().length).toBeGreaterThan(0) }); free()[0]!.answer(); await new Promise((done) => setImmediate(done)) }
    await stop()
    const had = new Set(readFileSync(join(folder, 'decisions.jsonl'), 'utf8').trim().split('\n').map((line) => partOf(JSON.parse(line) as Decision))), before = asked.length
    expect([had.size >= 7, had.has(12)]).toEqual([true, !isFirstHeld])
    expect(firsts().some((text) => text.includes('Part 91 is'))).toBe(true)
    expect(JSON.parse(readFileSync(join(folder, 'past.json'), 'utf8'))).not.toHaveProperty('isOver')

    isHeld = false
    await start()
    await isOver()
    expect(parts()).toEqual(theirs)
    const since = asked.slice(before).filter(({ system }) => system === ASK).map(({ text }) => Number(/Part (\d+) is ready/.exec(text)![1]))
    expect(since.filter((part) => had.has(part))).toEqual([])
    // What is known to be done is how far back all of them are: with the newest held, that is nothing yet.
    if (!isFirstHeld) expect(since).not.toContain(91)
    // Each is a line once.
    expect(readFileSync(join(folder, 'decisions.jsonl'), 'utf8').trim().split('\n')).toHaveLength(theirs.length)
  })

  it('is seen by the pick, and by nothing that lists decisions', async () => {
    month()
    await start()
    await isOver()
    expect([decisions!.all(), decisions!.open(), changed]).toEqual([[], [], []])
    expect(steps.map(({ kind, title }) => [kind, title])).toEqual([['think', 'Looked back: 12 calls you made before']])
    const asks = { kind: 'design' as const, t: new Date(NOW).toISOString(), question: 'Which way for part 13?', options: ['Way one', 'Way two'], facts: [], spoken: '' }
    expect(nearest(asks, known(asks, [...decisions!.past(), ...decisions!.all()]), 'UTC')).toHaveLength(12)
    // Those that Chief opens are numbered as if it had never looked back.
    const d = decisions!.add({ kind: 'ship', agent: 'here-Shop', message: 1, question: 'Now?', options: ['Yes', 'No'], facts: [], spoken: 'Now?', pick: 0, why: 'w' })
    expect(d.id).toBe('d1-aaa')
    expect(decisions!.all()).toHaveLength(1)
  })

  it('has two asked at once at most while the model is as fast as ever, and none while the person speaks', async () => {
    month()
    isHeld = true
    const free = holdLooks()
    try {
      await start()
      await new Promise((done) => setTimeout(done, 60))
      expect(asked).toHaveLength(0)
    } finally { free() }
    await until(() => { expect(waiting).toHaveLength(AT_ONCE) })
    // They speak: what runs is stopped, and asked again after.
    const again = holdLooks()
    try { await until(() => { expect(waiting).toHaveLength(0) }) } finally { again() }
    isHeld = false
    for (const one of waiting) one.answer()
    await until(() => { for (const one of waiting) one.answer(); expect(decisions!.past()).toHaveLength(12) })
    expect([most, AT_ONCE]).toEqual([2, 2])
  })

  it('has one at a time while nobody can tell how fast the model is, and none while it is slow or does not answer', async () => {
    const theirs = month()
    isHeld = true
    pace = undefined
    await start({ againMs: 20 })
    // Every one of these is a while in which a second could have begun.
    for (let i = 0; i < 6; i++) { await until(() => { expect(waiting).toHaveLength(1) }); await new Promise((done) => setTimeout(done, 10)); waiting[0]!.answer() }
    expect(most).toBe(1)
    pace = 'slow'
    isHeld = false
    await until(() => { for (const one of waiting) one.answer(); expect(logs.join('\n')).toContain('goes on later, as the model is slow') })
    const before = asked.length, read = here.asked('session_tail').length
    await new Promise((done) => setTimeout(done, 80))
    pace = 'silent'
    await new Promise((done) => setTimeout(done, 80))
    // Nor is anything read for it meanwhile, however often it looks whether it may go on.
    expect([asked.length, here.asked('session_tail').length]).toEqual([before, read])
    expect(kept()).toMatchObject({ of: 13 })
    expect(kept().looked).toBeLessThan(13)
    pace = 'usual'
    await isOver()
    expect(parts()).toEqual(theirs)
    expect(new Set(firsts()).size).toBe(firsts().length)
  })

  it('begins none while a look, a talk or Think is under way, and goes on after it', async () => {
    const theirs = month(), over = underWay()
    await start({ quietMs: 20 })
    await new Promise((done) => setTimeout(done, 120))
    expect(asked).toEqual([])
    // Think is over, and a look at an agent begins.
    isHeld = true
    const look = reason({ system: 'look', text: 'an agent stopped', access, thinking: 1_024, maxTokens: 1_500, timeoutMs: 5_000 })
    over()
    await new Promise((done) => setTimeout(done, 120))
    expect(asked.map(({ system }) => system)).toEqual(['look'])
    isHeld = false
    waiting[0]!.answer()
    await look
    await isOver()
    expect(parts()).toEqual(theirs)
  })

  it('stops once the pick has enough to go by, with the newest, and counts what Chief has seen them decide since', async () => {
    month()
    // All but five of what is enough was decided while Chief was there. One waits, and one was answered in a way nobody knows.
    const book = new Book(folder)
    const own = { kind: 'ship', agent: 'x', machine: 'here', message: 1, question: 'Now?', options: ['Yes', 'No'], facts: [], spoken: 'Now?', pick: 0, why: 'w', by: 'm', t: new Date(NOW - DAY).toISOString() }
    for (let n = 1; n <= ENOUGH - 5; n++) book.write('decisions', { ...own, id: `d${n}-aaa`, call: 1, words: 'no', how: 'said', called: new Date(NOW - DAY + 1).toISOString() })
    book.write('decisions', { ...own, id: 'd98-aaa' })
    book.write('decisions', { ...own, id: 'd99-aaa', how: 'typed', words: 'hm', called: new Date(NOW - DAY + 1).toISOString() })
    await start()
    await isOver()
    expect(parts()).toEqual([12, 11, 10, 9, 8])
    // And the one between them that chose neither. Nothing was asked that could not have been wanted.
    expect(firsts()).toHaveLength(6)
    expect(steps.map(({ title }) => title)).toEqual(['Looked back: 5 calls you made before'])
  })

  it('looks at so many answers at most, whatever it found in them', async () => {
    month()
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: PASS, since: new Date(NOW - 30 * DAY).toISOString(), until: new Date(NOW).toISOString(), looked: LOOKED_MOST - 3, machines: {} }))
    await start()
    await isOver()
    expect(parts()).toEqual([12, 11, 10])
    expect(kept()).toMatchObject({ looked: LOOKED_MOST, of: LOOKED_MOST })
  })

  it('says how far it is, and that it is done, in numbers alone', async () => {
    month()
    isHeld = true
    pace = undefined
    await start()
    await until(() => { expect(waiting).toHaveLength(1) })
    expect(kept()).toMatchObject({ looked: 0, of: 13 })
    isHeld = false
    waiting[0]!.answer()
    await isOver()
    expect(kept()).toMatchObject({ looked: 13, of: 13, isOver: true })
    expect(readFileSync(join(folder, 'past.json'), 'utf8')).not.toMatch(/canary|part|way/i)
  })

  it('goes on later when the model fails, and leaves out only the answer that it fails at each time', async () => {
    const theirs = month()
    says = (system, text) => (/Part 7 is/.test(text) ? 500 : reads(system, text))
    await start({ againMs: 5 })
    await isOver()
    expect(parts()).toEqual(theirs.filter((part) => part !== 7))
    expect(firsts().filter((text) => text.includes('Part 7 is'))).toHaveLength(3)
  })

  it('waits for a model that is out of reach, and for a computer that is off, and loses nothing by either', async () => {
    const theirs = month()
    other.isOn = false
    // Long enough for each to have been given up, were it counted against them.
    let down = 40
    says = (system, text) => (down-- > 0 ? 401 : reads(system, text))
    await start({ againMs: 20 })
    await until(() => { expect(parts()).toEqual(theirs.filter((part) => ![4, 6, 9, 11].includes(part))) })
    expect(logs.filter((line) => line.includes('goes on later'))).toEqual(['[chief] past: it goes on later, as the model is slow or out of reach, or a computer is'])
    other.isOn = true
    await isOver()
    expect(parts()).toEqual(theirs)
  })

  it('is done once for the person: what another computer\'s Chief found is not looked for again', async () => {
    month()
    const line = { on: 'bbbbbbbb', n: 1, w: new Date(NOW - 1_000).toISOString(), id: 'p1', t: new Date(NOW - 9 * DAY).toISOString(), kind: 'design', agent: 'x', machine: 'other', message: 0, question: 'Which way for part 1?', options: ['Way one', 'Way two'], facts: [], spoken: '', pick: -1, why: '', by: 'm', call: 1, how: 'typed', called: new Date(NOW - 9 * DAY).toISOString(), imported: true }
    writeFileSync(join(folder, 'decisions.jsonl'), `${JSON.stringify(line)}\n`)
    await start()
    await isOver()
    expect(asked).toHaveLength(0)
    expect(decisions!.past()).toHaveLength(1)
    expect(steps).toEqual([])
  })

  it('takes back what a pass that went wrong brought in, on every computer, and is done anew', async () => {
    const theirs = month()
    // An older build looked back and took a schedule's words, and others', for theirs: here, and on a computer that shares its log.
    const wrong = (on: string, n: number, agent: string, part: number) => {
      const at = new Date(NOW - part * 3_600_000).toISOString()
      return { on, n, w: new Date(NOW - DAY + n).toISOString(), id: pastId({ agent, at }, PASS - 1), t: at, kind: 'design', agent, machine: 'here', message: 0, question: `Which way for part ${part}?`, options: ['Way one', 'Way two'], facts: [], spoken: '', pick: -1, why: '', by: 'm', call: 1, words: 'what a schedule says', how: 'typed', called: at, imported: true }
    }
    const byHand = { ...wrong('aaaaaaaa', 3, 'x', 70), id: 'p001' }
    writeFileSync(join(folder, 'decisions.jsonl'), [wrong('aaaaaaaa', 1, 'here-None', 93), wrong('aaaaaaaa', 2, 'here-Shop', 80), byHand, wrong('bbbbbbbb', 1, 'other-Docs', 81)].map((line) => `${JSON.stringify(line)}\n`).join(''))
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: PASS - 1, since: new Date(NOW - 30 * DAY).toISOString(), until: new Date(NOW).toISOString(), looked: 3, machines: { here: 'all', other: 'all' }, isOver: true }))
    // What was put there by hand is no pass's, and stays.
    decisions = await openDecisions({ book: new Book(folder), reader: { agents: () => [], agent: () => undefined, follow: () => () => {} } as unknown as Reader, model: 'm', log: () => {} })
    expect(decisions.past()).toHaveLength(4)
    decisions.stop()

    await start()
    await isOver()
    expect(parts().filter((part) => part !== 70)).toEqual(theirs)
    expect(parts()).toContain(70)
    const asks = { kind: 'design' as const, t: new Date(NOW).toISOString(), question: 'Which way for part 93?', options: ['Way one', 'Way two'], facts: [], spoken: '' }
    expect(known(asks, decisions!.past()).some(({ words }) => words === 'what a schedule says' )).toBe(true)
    expect(known(asks, decisions!.past()).filter(({ words }) => words === 'what a schedule says').map(({ id }) => id)).toEqual(['p001'])
    // The file says so to whoever else reads it, another computer's Chief and the training: the last line of each is no call.
    const last = new Map(readFileSync(join(folder, 'decisions.jsonl'), 'utf8').trim().split('\n').map((line) => { const d = JSON.parse(line) as Decision; return [d.id, d] }))
    for (const part of [93, 80, 81]) expect([...last.values()].find((d) => partOf(d) === part)).toMatchObject({ how: 'moved_on' })
    for (const part of [93, 80, 81]) expect([...last.values()].find((d) => partOf(d) === part)).not.toHaveProperty('call')
    // Once: the next start takes nothing back, and asks nothing.
    const before = asked.length, lines = readFileSync(join(folder, 'decisions.jsonl'), 'utf8')
    await stop()
    await start()
    await past!.close()
    expect([asked.length, readFileSync(join(folder, 'decisions.jsonl'), 'utf8')]).toEqual([before, lines])
  })

  it('does not find again what they had Chief forget', async () => {
    month()
    const none = { decisions: {}, talk: {}, rules: {}, settings: {} }
    // They said so four days and a half ago, and all that Chief had is deleted.
    writeFileSync(join(folder, 'book.json'), JSON.stringify({ me: 'aaaaaaaa', forgot: { w: new Date(NOW - 4.5 * DAY).toISOString(), have: none } }))
    await start()
    await isOver()
    expect(parts()).toEqual([12, 11, 10])
    expect(asked.map(({ text }) => text).join('\n')).not.toMatch(/Part [1-9] is/)
  })

  it('gives the model no key, and keeps none', async () => {
    const shop = here.agent('Shop'), key = `sk-ant-api03-${'a1B2'.repeat(12)}`, itsKey = `tvly-${'c3D4'.repeat(8)}`
    here.now = NOW - 5 * DAY
    here.prompt(shop, 'Go on with part 1')
    here.say(shop, `Part 1 is ready with password=hunter2hunter2 and ${itsKey} in it. Way one or way two?`)
    here.prompt(shop, `way one, because ${key} and ${itsKey} work`)
    here.say(shop, 'Done.')
    here.now = other.now = NOW
    await start()
    await isOver()
    expect(parts()).toEqual([1])
    for (const text of [...asked.map(({ text: told }) => told), readFileSync(join(folder, 'decisions.jsonl'), 'utf8')]) expect(text).not.toMatch(/hunter2|a1B2a1B2|c3D4c3D4/)
  })

  it('keeps a reason only when it is in their own words', async () => {
    month((part) => `way ${part % 2 ? 'one' : 'two'}`)
    await start()
    await isOver()
    expect(decisions!.past().every((d) => d.reason === undefined)).toBe(true)
  })

  it.each([
    ['The report is written, 12 pages. Anything else?', false], ['Step 2 of 5 is done. Shall I continue with step 3?', false], ['It is cleared when the server restarts. Does that help?', false],
    ['14 packages are updated. Is there something else you want me to look at?', false], ['All 58 tests pass.', false], ['Done as agreed. Want me to go ahead?', false],
    ['The checkout works. Should I put it live tonight, or wait until after the sale?', true], ['Shall I continue with the app or with the site?', true],
    ['Three names are free: Harbor, Lantern and Juniper. Which one is it? Anything else?', true], ['Sentry is $29 a month. Want me to sign up?', true], ['Let me know which of the two you want.', true],
  ])('asks no model about how an agent ends what is done: %j', (said, is) => { expect(leaves(said)).toBe(is) })

  it.each([
    ['', 'way two, and please write down why you did it that way for me', 'way two, and please write down why you did it that way for me'],
    [', with other numbers in them', 'way two for 12 of the 40 pages, and please write down why you did it that way for me', 'way two for 31 of the 44 pages, and please write down why you did it that way for me'],
  ])('learns nothing from long words that were said more than once%s, as they may be a schedule\'s that did not keep its time', async (_, once, again) => {
    const shop = here.agent('Shop')
    for (const [days, part, answer] of [[9, 1, once], [4, 2, 'way one'], [2, 3, again]] as const) ends(here, shop, days, part, answer)
    here.now = other.now = NOW
    await start()
    await isOver()
    expect(parts()).toEqual([2])
  })

  it('keeps no yes to what was routine', async () => {
    const shop = here.agent('Shop')
    ends(here, shop, 5, 1, 'way one')
    here.now = NOW - 4 * DAY
    here.prompt(shop, 'Go on')
    here.say(shop, 'This is routine. Part 2 is ready. Way one or way two?')
    here.prompt(shop, 'way one')
    here.say(shop, 'Done.')
    here.now = other.now = NOW
    await start()
    await isOver()
    expect(parts()).toEqual([1])
    expect([firsts().length, seconds().length]).toEqual([2, 1])
  })

  it('names the same answer the same on every computer', () => {
    expect(pastId({ agent: 'a', at: '2026-12-01T00:00:00.000Z' })).toMatch(/^p[0-9a-f]{10}$/)
    expect(pastId({ agent: 'a', at: '2026-12-01T00:00:00.000Z' })).not.toBe(pastId({ agent: 'a', at: '2026-12-01T00:00:01.000Z' }))
  })
})
