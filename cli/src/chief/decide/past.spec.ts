import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefAgent, Decision, PastAnswer, Step, Trace } from '../types.js'
import { FakeReader } from '../brain/testing/fakes.js'
import { LookFailed, type LookAccess } from '../brain/reason.js'
import { AT_ONCE, openPast, PAGE, type Past } from './past.js'
import { PASS, pastId, type None } from './read.js'

/** What somebody who does not exist typed on two computers. How one answer is read is read.spec.ts's, and who finds them collect.spec.ts's. */
const at = (n: number): string => new Date(Date.parse('2026-10-01T00:00:00.000Z') + n * 60 * 60_000).toISOString()
const typed = (n: number, more: Partial<PastAnswer> = {}): PastAnswer => ({ agent: `s${n}`, machine: n % 3 ? 'desk' : 'laptop', project: 'garden', at: at(n), said: `Part ${n} is ready. One way or two?`, began: '', words: `one, for ${n}`, ...more })
const numbers = (from: number, to: number): number[] => Array.from({ length: from - to + 1 }, (_, i) => from - i)

let folder: string, shelf: PastAnswer[], isOff: Set<string>, asked: Array<{ machine: string; before?: string }>
/** Reachable, and with no page to give: Harness is older there, or still reads. */
let neverGives: Set<string>
let kept: Decision[], own: Decision[], tookBack: string[], logs: string[], steps: Array<Partial<Step>>, told: number
let pace: 'usual' | 'slow' | 'silent' | undefined, forgot: { w: string } | undefined
/** What the reading gives for each, what is under way, and how many at once at most. */
let reads: (answer: PastAnswer) => Decision | None | Error, seen: number[], under: Array<{ n: number; go(): void }>, most: number, isHeld: boolean
let past: Past | undefined
/** The agents as Listen has them, and what was typed to them since. */
let live: FakeReader, clock: number, answers: PastAnswer[]
const decided = (answer: PastAnswer): Decision => ({ id: pastId(answer), t: answer.at, called: answer.at, kind: 'design', agent: answer.agent, machine: answer.machine, message: answer.talk?.findLast(({ from }) => from === 'agent')!.message ?? 0, question: 'Which way?', options: ['One', 'Two'], facts: [], spoken: '', pick: -1, why: '', by: 'm', call: 0, words: answer.words, how: 'typed', imported: true })
const numberOf = ({ agent }: Pick<PastAnswer, 'agent'>): number => Number(agent.slice(1))

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'chief-past-'))
  shelf = numbers(40, 1).map((n) => typed(n)); isOff = new Set(); neverGives = new Set(); asked = []; kept = []; own = []; tookBack = []; logs = []; steps = []; told = 0; pace = 'usual'; forgot = undefined
  reads = decided; seen = []; under = []; most = 0; isHeld = false; past = undefined
  clock = Date.parse(at(60)); live = new FakeReader(() => clock); answers = []
})
afterEach(async () => { await past?.close(); rmSync(folder, { recursive: true, force: true }) })

function open(more: { againMs?: number; soonMs?: number; afterMs?: number; now?: () => number } = {}): void {
  past = openPast({
    book: { folder, get forgot() { return forgot as never } }, access: {} as LookAccess, log: (line) => logs.push(line), trace: ((step) => { steps.push(step); return 's' }) as Trace, pace: () => pace, told: () => { told++ },
    decisions: { all: () => own, past: () => kept, bringIn: (d) => { kept.push(d) }, takeBack: (id) => { tookBack.push(id); kept = kept.filter((d) => d.id !== id) } },
    reader: {
      agents: () => live.agents(), read: (id, options) => live.read(id, options), follow: (told) => live.follow(told),
      machines: () => ['desk', 'laptop'].map((id) => ({ id, name: id, reachable: !isOff.has(id) })),
      past: async (machine, { before, limit }) => {
        asked.push({ machine, ...(before && { before }) })
        if (isOff.has(machine) || neverGives.has(machine)) return null
        const all = shelf.filter((one) => one.machine === machine && (!before || one.at < before)), last = all[limit - 1]?.at
        const answers = last === undefined ? all : all.filter((one) => one.at >= last)
        return { answers, more: answers.length < all.length }
      },
    },
    read: async (answer, _access, signal) => {
      seen.push(numberOf(answer)); answers.push(answer)
      if (isHeld) await new Promise<void>((go) => { const one = { n: numberOf(answer), go: () => { under = under.filter((other) => other !== one); go() } }; under.push(one); most = Math.max(most, under.length); signal.addEventListener('abort', one.go) })
      if (signal.aborted) throw new LookFailed('cancelled')
      const found = reads(answer)
      if (found instanceof Error) throw found
      return found
    },
    againMs: 10, soonMs: 10, slowMs: 5, ...more,
  })
}
const isDone = async (): Promise<void> => { await vi.waitFor(() => { expect(past!.isOver()).toBe(true) }, { timeout: 3_000, interval: 2 }) }
const found = (): number[] => kept.map(numberOf).sort((a, b) => b - a)

describe('Chief looks back', () => {
  it('drops an answer already with the model when learning is stopped', async () => {
    isHeld = true
    open()
    await vi.waitFor(() => expect(under.length).toBeGreaterThan(0))
    await past!.close()
    expect([kept, told, steps]).toEqual([[], 0, []])
    expect(() => readFileSync(join(folder, 'past.json'))).toThrow()
  })
  it('at all that they typed on every computer, the newest first, and says in numbers what came of it', async () => {
    reads = (answer) => (numberOf(answer) % 4 ? 'settles nothing' : decided(answer))
    open()
    await isDone()
    expect(seen).toEqual(numbers(40, 1))
    expect(found()).toEqual(numbers(40, 1).filter((n) => n % 4 === 0))
    expect(logs).toEqual(['[chief] past: looked back, 40 answers looked at, 10 kept, 30 settles nothing'])
    expect(steps.map(({ kind, title }) => [kind, title])).toEqual([['think', 'Looked back: 10 calls you made before']])
    // Of each that was kept, and of the end.
    expect(told).toBe(11)
    expect(readFileSync(join(folder, 'past.json'), 'utf8')).not.toMatch(/garden|for 4/)
  })
  it('has another computer that is on read right after a start, at which none is within reach yet, and it may still read itself; one that is off waits', async () => {
    isOff.add('laptop')
    neverGives.add('laptop')
    open({ againMs: 60_000, soonMs: 30 })
    await vi.waitFor(() => { expect(logs).toEqual(['[chief] past: it goes on later, as the model or a computer is out of reach: 1 of 2 computers read to the end, 1 to go']) }, { timeout: 3_000, interval: 2 })
    isOff.clear()
    await vi.waitFor(() => { expect(asked.map(({ machine }) => machine)).toContain('laptop') }, { timeout: 3_000, interval: 2 })
    neverGives.clear()
    await isDone()
    expect(seen).toHaveLength(40)
  })
  it('leaves out an answer that only handed over a password, before a model reads it, and one said before another', async () => {
    shelf = [typed(4, { said: 'What is the password?', words: 'sunflower' }), typed(3, { began: 'mã là 123456' }), typed(2, { said: 'What is the password?', words: 'sunflower', form: { question: 'What is the password?', options: [{ label: 'sunflower', description: '' }, { label: 'none', description: '' }] } })]
    const begun: string[] = []
    reads = (answer) => { begun.push(answer.began); return decided(answer) }
    open()
    await isDone()
    expect([seen, begun]).toEqual([[3, 2], ['', '']])
  })
  it('once: a second start asks for nothing', async () => {
    open()
    await isDone()
    await past!.close()
    const before = asked.length
    open()
    expect(past!.isOver()).toBe(true)
    await past!.close()
    expect([asked.length, seen.length, steps.length]).toEqual([before, 40, 1])
  })
  it('a page at a time, at every one that is there, however many it has already', async () => {
    shelf = numbers(3 * PAGE, 1).map((n) => typed(n, { machine: 'desk' }))
    kept = numbers(4_000, 1).map((n) => ({ ...decided(typed(n, { words: `other ${n}` })), id: `d${n}-aaa` }))
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: PASS, began: new Date().toISOString(), looked: 30_000, machines: {} }))
    open()
    await isDone()
    expect(seen).toEqual(numbers(3 * PAGE, 1))
    expect(kept).toHaveLength(4_000 + 3 * PAGE)
    expect(asked.filter(({ machine }) => machine === 'desk')).toHaveLength(3)
  })
  it('on from where one stopped that had thought it was enough', async () => {
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: PASS, began: new Date().toISOString(), looked: 10_000, machines: { desk: at(31), laptop: at(30) }, isOver: true }))
    open()
    expect(past!.isOver()).toBe(false)
    await isDone()
    expect(seen).toEqual(numbers(29, 1))
  })
  it('from the first that it saw itself: what they decided since is known', async () => {
    own = [{ ...decided(typed(30)), id: 'd1-aaa' }, { ...decided(typed(35)), id: 'd2-aaa' }]
    open()
    await isDone()
    expect(seen).toEqual(numbers(29, 1))
  })

  it('has two read at once while the model is as fast as ever, one while nobody can tell, and none while it is slow', async () => {
    isHeld = true
    pace = undefined
    open()
    for (const n of [40, 39]) { await vi.waitFor(() => { expect(under.map((one) => one.n)).toEqual([n]) }); await new Promise((done) => setTimeout(done, 15)); under[0]!.go() }
    expect(most).toBe(1)
    pace = 'usual'
    under[0]?.go()
    await vi.waitFor(() => { expect(under).toHaveLength(AT_ONCE) })
    pace = 'slow'
    for (const one of [...under]) one.go()
    await new Promise((done) => setTimeout(done, 40))
    expect(under).toEqual([])
    // And goes on by itself, with nothing asked for twice.
    pace = 'usual'
    isHeld = false
    await isDone()
    expect([most, seen.length, new Set(seen).size, logs.length]).toEqual([2, 40, 40, 1])
  })

  it.each([['in its turn', 0], ['with the newest still under way', 1]])('goes on after a restart in the middle, stopped %s, and loses none', async (_, held) => {
    isHeld = true
    open()
    while (seen.length < 12) { await vi.waitFor(() => { expect(under.length).toBeGreaterThan(held) }); under[held]!.go() }
    await past!.close()
    const had = found(), read = seen.length
    isHeld = false
    open()
    await isDone()
    expect(found()).toEqual(numbers(40, 1))
    // None that was kept is read again.
    expect(seen.slice(read).filter((n) => had.includes(n))).toEqual([])
    expect(new Set(kept.map(({ id }) => id)).size).toBe(40)
  })
  it('leaves out an answer that the model fails at each time, and waits for one that is out of reach', async () => {
    let down = 20
    reads = (answer) => (numberOf(answer) === 7 ? new LookFailed('model') : down-- > 0 ? new LookFailed('unreachable') : decided(answer))
    open()
    await isDone()
    expect(found()).toEqual(numbers(40, 1).filter((n) => n !== 7))
    expect(seen.filter((n) => n === 7)).toHaveLength(3)
    expect(logs[0]).toBe('[chief] past: it goes on later, as the model or a computer is out of reach: 0 of 2 computers read to the end, 2 to go')
    expect(logs).toHaveLength(2)
  })
  it('goes on soon after each answer that failed, however many did, as long as others come through', async () => {
    const failed = new Set<number>()
    reads = (answer) => { const n = numberOf(answer); if (n % 5 || failed.has(n)) return decided(answer); failed.add(n); return new LookFailed('timeout') }
    open({ soonMs: 1, againMs: 60_000 })
    await isDone()
    expect([failed.size, found()]).toEqual([8, numbers(40, 1)])
  })
  it('a computer that is there and never has a page to give does not stop what the others have, and is not waited for longer than a week', async () => {
    neverGives.add('laptop')
    open()
    await vi.waitFor(() => { expect(found()).toEqual(numbers(40, 1).filter((n) => n % 3)) }, { timeout: 1_500, interval: 5 })
    // It may be one that is made new tomorrow.
    expect(past!.isOver()).toBe(false)
    neverGives.clear()
    await isDone()
    expect(found()).toEqual(numbers(40, 1))
    await past!.close()
    kept = []
    neverGives.add('laptop')
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: PASS, began: new Date(Date.now() - 8 * 86_400_000).toISOString(), looked: 0, machines: {} }))
    open()
    await isDone()
    expect(found()).toEqual(numbers(40, 1).filter((n) => n % 3))
  })
  it('and one that only reads yet is waited for, so that the newest of all come first', async () => {
    neverGives.add('laptop')
    open()
    await vi.waitFor(() => { expect(asked.some(({ machine }) => machine === 'laptop')).toBe(true) }, { interval: 1 })
    neverGives.clear()
    await isDone()
    expect(seen).toEqual(numbers(40, 1))
  })
  it('waits for a computer that is off, for a week', async () => {
    isOff.add('laptop')
    open()
    await vi.waitFor(() => { expect(found()).toEqual(numbers(40, 1).filter((n) => n % 3)) }, { timeout: 2_000 })
    expect(past!.isOver()).toBe(false)
    isOff.clear()
    await isDone()
    expect(found()).toEqual(numbers(40, 1))
    await past!.close()
    // And not longer.
    kept = []
    isOff.add('laptop')
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: PASS, began: new Date(Date.now() - 8 * 86_400_000).toISOString(), looked: 0, machines: {} }))
    open()
    await isDone()
    expect(found()).toEqual(numbers(40, 1).filter((n) => n % 3))
  })
})

describe('what counts once', () => {
  it('is a session that was copied to another computer, and what they answered to the same message twice', async () => {
    const copied = typed(20, { agent: 's900', machine: 'laptop' }), twice = typed(39, { agent: 's901', said: typed(5).said, words: typed(5).words })
    shelf = [...shelf, copied, twice].sort((a, b) => b.at.localeCompare(a.at))
    open()
    await isDone()
    expect(kept).toHaveLength(40)
    expect(seen).not.toContain(5)
    expect(seen.filter((n) => [20, 900].includes(n))).toHaveLength(1)
  })
  it('not each question of one form: these are as many', async () => {
    const form = (question: string) => typed(21, { agent: 's21', words: 'One', form: { question, options: [] } })
    shelf = [form('Which?'), form('When?'), form('Where?')]
    open()
    await isDone()
    expect(new Set(kept.map(({ id }) => id)).size).toBe(3)
  })
})

describe('of more than one Chief of theirs', () => {
  it('the next one goes on where another stopped', async () => {
    kept = numbers(40, 21).map((n) => ({ ...decided(typed(n)), on: 'bbbbbbbb' }))
    open()
    await isDone()
    expect(seen).toEqual(numbers(20, 1))
    expect(found()).toEqual(numbers(40, 1))
  })
})

/** The id that an older way of reading gave it. */
const older = (id: string, pass: string): string => `${pass}${id.split('-')[1]!}`
it('takes back what an older way of reading brought in, and looks at all of it anew, once', async () => {
  const ids = [older(pastId(typed(12)), 'p2-'), older(pastId(typed(13)), 'p')]
  kept = [{ ...decided(typed(12)), id: ids[0]! }, { ...decided(typed(13)), id: ids[1]! }, { ...decided(typed(50)), id: 'p001' }]
  writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: '2.1', began: at(0), looked: 3, machines: { desk: 'all', laptop: 'all' }, isAll: true }))
  open()
  expect(past!.isOver()).toBe(false)
  await isDone()
  expect(tookBack).toEqual(ids)
  expect(found()).toEqual([50, ...numbers(40, 1)])
  expect(logs[0]).toBe('[chief] past: 2 of an older pass are taken back')
  expect(JSON.parse(readFileSync(join(folder, 'past.json'), 'utf8'))).toMatchObject({ pass: PASS, isAll: true })
  await past!.close()
  const before = seen.length
  open()
  expect(past!.isOver()).toBe(true)
  await past!.close()
  expect(seen).toHaveLength(before)
})

it('takes them back one by one: what else Chief does has its turn in between, and one that is stopped on the way loses none', async () => {
  kept = numbers(30, 1).map((n) => ({ ...decided(typed(n)), id: older(pastId(typed(n)), 'p2-') }))
  // One of them was typed since Chief is there.
  kept[0] = { ...kept[0]!, message: 4 }
  writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: '2.1', began: at(0), looked: 3, machines: { desk: 'all', laptop: 'all' }, isAll: true, typed: { s30: 4 }, from: at(0) }))
  isOff = new Set(['desk', 'laptop'])
  open()
  let turns = 0
  while (tookBack.length < 20) { turns++; await new Promise((go) => setImmediate(go)) }
  expect(turns).toBeGreaterThan(15)
  await past!.close()
  expect(tookBack.length).toBeLessThan(30)
  expect(JSON.parse(readFileSync(join(folder, 'past.json'), 'utf8')).typed, 'all that was typed is read once more').toEqual({})
  open()
  await vi.waitFor(() => { expect(new Set(tookBack).size).toBe(30) })
  expect(tookBack).toHaveLength(30)
})
it('goes back from where what they type is read since, where that is earlier than the first that it saw itself', async () => {
  writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: '2.1', began: at(0), looked: 3, machines: { desk: 'all', laptop: 'all' }, isAll: true, typed: {}, from: at(30) }))
  own = [{ ...decided(typed(35)), id: 'd1-aaa' }]
  open()
  await isDone()
  expect(seen).toEqual(numbers(29, 1))
})
it('does not find again what they had Chief forget', async () => {
  forgot = { w: at(30) }
  open()
  await isDone()
  expect(seen).toEqual(numbers(40, 31))
})
it('stops at once', async () => {
  isHeld = true
  open()
  await vi.waitFor(() => { expect(under).toHaveLength(AT_ONCE) })
  await past!.close()
  expect([kept, logs, seen.length]).toEqual([[], [], AT_ONCE])
})

describe('and goes on, with what they type to their agents', () => {
  const MIN = 60_000, HOUR = 60 * MIN, real = setTimeout
  /** Nothing is on the shelves, and the look back is through. */
  beforeEach(() => {
    vi.useFakeTimers({ now: clock, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    shelf = []
    clock = Date.now()
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: PASS, began: new Date(clock).toISOString(), looked: 40, machines: { desk: 'all', laptop: 'all' }, isAll: true }))
    // An agent's name is no number here.
    reads = decided
  })
  afterEach(() => { vi.useRealTimers() })
  /** It lets others in between two answers. */
  const lets = async (): Promise<void> => { for (let n = 0; n < 60; n++) await new Promise((go) => { setImmediate(go) }) }
  const pass = async (ms: number): Promise<void> => { for (const end = clock + ms; clock < end;) { clock = Math.min(end, clock + 10_000); await vi.advanceTimersByTimeAsync(10_000); await lets() } }
  const starts = async (): Promise<void> => { open({ now: () => clock, againMs: 10 * MIN, soonMs: 10_000 }); await pass(10_000) }
  const again = async (): Promise<void> => { await past!.close(); await starts() }
  const says = (agent: ChiefAgent, text = 'Part 7 is ready. One way or two?') => live.write(agent, 'agent', text)
  /** Each a second after what was before it: an answer is known by when it was typed. */
  const types = (agent: ChiefAgent, text: string) => { clock += 1_000; return live.write(agent, 'person', text) }
  const words = (): string[] => answers.map((one) => one.words)
  const file = () => JSON.parse(readFileSync(join(folder, 'past.json'), 'utf8')) as { typed?: Record<string, number>; from?: string }

  it('an answer that nobody opened is kept, with its message\'s number and what they had begun it with, and not before five minutes', async () => {
    const site = live.add('Site', { folder: '/work/garden' })
    await starts()
    types(site, 'Draw the gate.')
    const asks = says(site)
    types(site, 'One, please.')
    await pass(4 * MIN)
    expect(seen).toEqual([])
    await pass(2 * MIN)
    // The first had nothing of an agent's before it.
    expect(answers).toEqual([{ agent: site.id, machine: site.machine, project: 'garden', at: expect.any(String), said: asks.text, began: 'Draw the gate.', talk: [expect.objectContaining({ from: 'person', text: 'Draw the gate.' }), { from: 'agent', message: asks.n, at: asks.at, text: asks.text }], words: 'One, please.' }])
    expect(kept).toMatchObject([{ agent: site.id, message: asks.n, call: 0, id: pastId(answers[0]!) }])
    expect(logs).toEqual(['[chief] past: 1 answers of today looked at, 1 kept'])
    expect([told, past!.isOver()]).toEqual([1, true])
  })
  it('with the end of their talk: what the agent told last, eight at most, and what they wrote before and between', async () => {
    const site = live.add('Site'), talk = (words: string): string[] => answers.find((its) => its.words === words)!.talk!.map(({ from, text }) => `${from}: ${text}`)
    await starts()
    types(site, 'Draw the gate.')
    says(site, 'The gate is drawn.')
    types(site, 'Good.')
    says(site, 'I paint it white now.')
    types(site, 'No, blue.')
    for (let i = 1; i <= 9; i++) says(site, `Coat ${i} is on.`)
    types(site, 'Stop at the last one.')
    says(site, 'What is the code of the shed?')
    types(site, 'sunflower77')
    says(site, 'It is open.')
    types(site, 'Good, paint it too.')
    await pass(6 * MIN)
    expect(talk('No, blue.')).toEqual(['person: Draw the gate.', 'agent: The gate is drawn.', 'person: Good.', 'agent: I paint it white now.'])
    expect(talk('Stop at the last one.')).toEqual(['person: No, blue.', ...Array.from({ length: 8 }, (_, i) => `agent: Coat ${i + 2} is on.`)])
    // What they handed over is in none.
    expect(talk('Good, paint it too.').slice(-4)).toEqual(['agent: Coat 9 is on.', 'person: Stop at the last one.', 'agent: What is the code of the shed?', 'agent: It is open.'])
  })
  it('but not one to an earlier message of which Chief has the call itself', async () => {
    const site = live.add('Site')
    await starts()
    const asks = says(site, 'White or blue?')
    says(site, 'I sand it meanwhile.')
    types(site, 'Blue.')
    own = [{ ...decided(typed(3)), id: 'd1-aaa', agent: site.id, message: asks.n, how: 'typed', call: 1, words: 'Blue.', imported: undefined } as unknown as Decision]
    reads = (answer) => ({ ...decided(answer), message: asks.n })
    await pass(6 * MIN)
    expect([seen.length, kept]).toEqual([1, []])
  })
  it('what was read live in this way stays as an older look back is done anew, and is not read again', async () => {
    const site = live.add('Site')
    await starts()
    says(site); types(site, 'One.')
    await pass(6 * MIN)
    const { typed: marks, from } = file(), its = kept[0]!, old = typed(3)
    await past!.close()
    shelf = [old]
    kept = [its, { ...decided(old), id: older(pastId(old), 'p2-') }]
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: '2.1', began: from, looked: 1, machines: { desk: 'all', laptop: 'all' }, isAll: true, typed: marks, from }))
    await starts()
    await pass(MIN)
    expect([tookBack, kept.map(({ id }) => id).sort(), words()]).toEqual([[older(pastId(old), 'p2-')], [its.id, pastId(old)].sort(), ['One.', old.words]])
    expect(file()).toMatchObject({ typed: marks, from })
  })
  it.each(['p2-', 't2-'])('what was read live in an older way (%s) is taken back, and all of it read once more, once', async (pass2) => {
    const site = live.add('Site')
    says(site); types(site, 'One.')
    says(site); types(site, 'Two.')
    await starts()
    await pass(6 * MIN)
    const [first, second] = kept as [Decision, Decision], id = older(first.id, pass2)
    kept = [{ ...first, id }, second]
    await again()
    await pass(MIN)
    // The second was read in this way already.
    expect([tookBack, kept.map((one) => one.id).sort(), words()]).toEqual([[id], [first.id, second.id].sort(), ['One.', 'Two.', 'One.']])
    await again()
    await pass(MIN)
    expect([tookBack.length, seen.length]).toEqual([1, 3])
  })
  it('also of who types all day long, and none twice', async () => {
    const site = live.add('Site')
    await starts()
    for (let n = 0; n < 30; n++) { says(site, `Part ${n} is ready. One way or two?`); types(site, `One for ${n}.`); await pass(MIN) }
    expect(words().length).toBeGreaterThan(20)
    await pass(10 * MIN)
    expect(words()).toEqual(Array.from({ length: 30 }, (_, n) => `One for ${n}.`))
  })
  it('two in a row to one message are both read, and the second has the first before it', async () => {
    const site = live.add('Site')
    await starts()
    const asks = says(site)
    types(site, 'One.'); types(site, 'And in blue.')
    await pass(6 * MIN)
    expect(answers.map((one) => [one.words, one.began])).toEqual([['One.', ''], ['And in blue.', 'One.']])
    expect(kept.map(({ message }) => message)).toEqual([asks.n, asks.n])
  })
  it('the same word to two agents in one minute is two answers', async () => {
    const [site, docs] = [live.add('Site'), live.add('Docs')]
    await starts()
    for (const agent of [site, docs]) { says(agent); types(agent, 'Yes.') }
    await pass(6 * MIN)
    expect(answers.map((one) => one.agent).sort()).toEqual([docs.id, site.id].sort())
  })
  it.each<[string, Partial<Decision>]>([['typed', { how: 'typed', call: 0 }], ['said', { how: 'said', call: 0 }], ['taken by Auto', { how: 'auto', call: 0 }], ['still open', { how: undefined, call: undefined }], ['put off', { how: 'later', call: undefined }]])('none to a message that Chief had opened itself: %s', async (_, is) => {
    const site = live.add('Site'), docs = live.add('Docs')
    await starts()
    const one = says(site), other = says(docs)
    own = [{ ...decided(typed(1)), id: 'd1-aaa', imported: undefined, agent: site.id, message: one.n, also: [{ agent: docs.id, message: other.n }], ...is } as unknown as Decision]
    types(site, 'One, please.'); types(docs, 'Two, please.')
    await pass(6 * MIN)
    expect(seen).toEqual([])
    // What it left behind is nobody's.
    own = [{ ...own[0]!, how: 'moved_on', call: undefined }]
    says(site); own[0]!.message = site.last
    types(site, 'Two then.')
    await pass(6 * MIN)
    expect(words()).toEqual(['Two then.'])
  })
  it('but one that they answered in words of which nobody knows which option they are is read like any other', async () => {
    const site = live.add('Site')
    await starts()
    const one = says(site), answer = types(site, 'Neither, leave it out.')
    own = [{ ...decided(typed(1)), id: 'd1-aaa', imported: undefined, agent: site.id, message: one.n, how: 'typed', call: undefined, words: 'Neither, leave it out.', called: answer.at } as unknown as Decision]
    await pass(6 * MIN)
    expect(words()).toEqual(['Neither, leave it out.'])
    // Where it is known that it was none of them, that is an answer.
    const next = says(site, 'And the gate? One way or two?')
    own = [{ ...own[0]!, message: next.n, call: null, words: 'no gate' } as Decision]
    types(site, 'No gate at all.')
    await pass(6 * MIN)
    expect(words()).toHaveLength(1)
  })
  it('nor what Chief gave the agent for them, nor the same words again that a decision of Chief\'s has', async () => {
    const site = live.add('Site')
    await starts()
    says(site)
    types(site, 'One\n\nThat is my answer to "One way or two?" What I said aloud to Chief: "One."')
    types(site, 'Make it blue.\n\nThis is for you, Site. I said it aloud to Chief.')
    says(site, 'Which one?')
    const last = types(site, 'Two, please!')
    own = [{ ...decided(typed(1)), id: 'd1-aaa', imported: undefined, agent: site.id, message: 1, how: 'said', call: 1, words: 'two please', called: last.at } as unknown as Decision]
    await pass(6 * MIN)
    expect(seen).toEqual([])
  })
  it('nor what an agent or a program wrote, a command, a paste, or a password that was asked for', async () => {
    const site = live.add('Site')
    await starts()
    says(site)
    live.write(site, 'other', 'One.')
    for (const text of ['/compact', '<task-notification>One.</task-notification>', '[m1234567 from Lead · Claude Code · Desk] One.', 'x'.repeat(2_000)]) types(site, text)
    says(site, 'What is the password?')
    types(site, 'sunflower')
    await pass(6 * MIN)
    expect([seen, kept]).toEqual([[], []])
    // They are done with all the same.
    expect(file().typed).toEqual({ [site.id]: live.agent(site.id)!.last })
  })
  it('and an agent that is told the same each day has each of them read', async () => {
    const site = live.add('Site')
    await starts()
    const first = says(site)
    own = [{ ...decided(typed(1)), id: 'd1-aaa', imported: undefined, agent: site.id, message: first.n, how: 'typed', call: 0, words: 'Yes.', called: new Date(clock).toISOString() } as unknown as Decision]
    clock += 24 * HOUR; vi.setSystemTime(clock)
    says(site, 'Part 8 is ready. One way or two?'); types(site, 'Yes.')
    await pass(6 * MIN)
    expect(words()).toEqual(['Yes.'])
  })
  it('no key that stands in it goes to a model', async () => {
    const site = live.add('Site')
    await starts()
    says(site, 'It runs with sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGh now. One way or two?')
    types(site, 'One, see https://example.com/a')
    await pass(6 * MIN)
    expect(JSON.stringify(answers)).not.toMatch(/AbCdEfGh|example\.com/)
    expect(answers).toHaveLength(1)
  })
  it('goes on after a restart in the middle where it was, and reads none twice', async () => {
    const site = live.add('Site')
    await starts()
    for (let n = 0; n < 12; n++) { says(site, `Part ${n}. One way or two?`); types(site, `One for ${n}.`) }
    isHeld = true
    await pass(5 * MIN + 20_000)
    under[0]!.go(); await pass(10_000); under[0]!.go(); await pass(10_000)
    await past!.close()
    const had = kept.length
    expect(had).toBeGreaterThan(1)
    isHeld = false; answers = []
    await starts()
    await pass(MIN)
    expect(kept).toHaveLength(12)
    expect(new Set(kept.map(({ id }) => id)).size).toBe(12)
    expect(answers).toHaveLength(12 - had)
  })
  it('the first start of somebody who has Chief for three days reads these three days, and nothing before them', async () => {
    const site = live.add('Site')
    const day = async (word: string): Promise<void> => { says(site, `${word}: one way or two?`); types(site, `One ${word}.`); clock += 24 * HOUR; vi.setSystemTime(clock) }
    await day('before')
    // Chief came then.
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: PASS, began: new Date(clock + HOUR).toISOString(), looked: 40, machines: { desk: 'all', laptop: 'all' }, isAll: true }))
    own = [{ ...decided(typed(1)), id: 'd1-aaa', imported: undefined, agent: 'other', message: 9, t: new Date(clock).toISOString() } as unknown as Decision]
    for (const word of ['first', 'second', 'third']) await day(word)
    await starts()
    expect(words()).toEqual(['One first.', 'One second.', 'One third.'])
    await again()
    expect(words()).toHaveLength(3)
  })
  it('one that has more than a page of them in that time is read whole', async () => {
    const site = live.add('Site')
    for (let n = 0; n < PAGE + 30; n++) { says(site, `Part ${n}. One way or two?`); types(site, `One for ${n}.`) }
    clock += HOUR; vi.setSystemTime(clock)
    await starts()
    await pass(MIN)
    expect(words()).toHaveLength(PAGE + 30)
  })
  it('another computer that takes over begins a day before the newest that was kept, and passes over what is there', async () => {
    rmSync(join(folder, 'past.json'))
    const site = live.add('Site')
    const day = (n: number): void => { says(site, `Part ${n}: one way or two?`); types(site, `One ${n}.`); clock += 20 * HOUR; vi.setSystemTime(clock) }
    for (const n of [1, 2, 3, 4]) day(n)
    own = [{ ...decided(typed(1)), id: 'd1-aaa', imported: undefined, agent: 'other', message: 9, t: at(0) } as unknown as Decision]
    // The other had come to the third.
    const third = (await live.read(site.id, { by: 'person' }))[2]!
    kept = [{ ...decided(typed(1)), id: pastId({ agent: site.id, at: third.at }), agent: site.id, message: 5, called: third.at }]
    await starts()
    expect(words()).toEqual(['One 2.', 'One 4.'])
    // And a restart begins no anew: the newest that was kept is its own now.
    expect(file().from).toBe(new Date(Date.parse(third.at) - 24 * HOUR).toISOString())
  })
  it('after they had Chief forget, nothing older', async () => {
    const site = live.add('Site')
    says(site); types(site, 'One, before.')
    clock += HOUR; vi.setSystemTime(clock)
    forgot = { w: new Date(clock).toISOString() }
    own = [{ ...decided(typed(1)), id: 'd1-aaa', imported: undefined, agent: 'other', message: 9, t: at(0) } as unknown as Decision]
    clock += MIN; vi.setSystemTime(clock)
    says(site); types(site, 'One, after.')
    clock += HOUR; vi.setSystemTime(clock)
    await starts()
    expect(words()).toEqual(['One, after.'])
  })
  it('none while the model is slow, and it is asked again where it gives no answer', async () => {
    const site = live.add('Site')
    await starts()
    pace = 'slow'
    says(site); types(site, 'One.')
    await pass(20 * MIN)
    expect(seen).toEqual([])
    let fails = 1
    reads = (answer) => (fails-- > 0 ? new LookFailed('unreachable') : decided(answer))
    pace = 'usual'
    // It looks whether the model still is by the real clock.
    await new Promise((done) => real(done, 30))
    await pass(MIN)
    expect([seen.length, kept.length]).toEqual([2, 1])
  })
  it('goes on ten seconds after an answer that failed where others came through, and waits twice as long each time that none did', async () => {
    const site = live.add('Site')
    await starts()
    for (const word of ['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.']) { says(site, `Part ${word} One way or two?`); types(site, word) }
    let fails = 1
    reads = (answer) => (answer.words === 'Three.' && fails-- > 0 ? new LookFailed('timeout') : decided(answer))
    // While it reads they type on, which is read in its own time and makes nothing wait.
    live.write(live.add('Shop'), 'person', 'Hang the sign.')
    await pass(6 * MIN)
    expect(new Set(kept.map(({ id }) => id)).size).toBe(6)
    expect(logs.filter((line) => line.includes('goes on'))).toEqual(['[chief] past: what they typed goes on in 10 s: the model gave no answer (timeout)'])
    reads = () => new LookFailed('unreachable')
    says(site); types(site, 'Seven.')
    const before = seen.length, tries: number[] = []
    for (let minute = 1; minute <= 30; minute++) { await pass(MIN); tries.push(seen.length - before) }
    // At 5 minutes, and then 10, 20, 40, 80, 160, 320 and 600 seconds after the one before.
    expect([tries[4], tries[5], tries[6], tries[7], tries[10], tries[15], tries[25]]).toEqual([1, 3, 4, 5, 6, 7, 8])
    expect(logs.filter((line) => line.includes('unreachable'))).toHaveLength(1)
  })
  it('goes in between while it looks back, once what is under way is done, and never are more than two read at once', async () => {
    rmSync(join(folder, 'past.json'))
    shelf = numbers(40, 1).map((n) => typed(n))
    isHeld = true
    const site = live.add('Site'), one = async (): Promise<void> => { under[0]!.go(); await pass(10_000) }
    await starts()
    await one()
    says(site); types(site, 'One, now.')
    await pass(4 * MIN)
    await one()
    expect(words()).not.toContain('One, now.')
    await pass(2 * MIN)
    // What is under way goes first, and nothing new of the look back.
    const before = words().length
    for (let n = 0; n < AT_ONCE - 1; n++) { await one(); expect(words()).toHaveLength(before) }
    await one()
    expect([words().slice(before), under.length]).toEqual([['One, now.'], 1])
    await one()
    expect([under.length, past!.isOver(), kept.some((its) => its.words === 'One, now.')]).toEqual([AT_ONCE, false, true])
    isHeld = false
    for (const its of [...under]) its.go()
    await pass(MIN)
    expect([past!.isOver(), most, kept.length, new Set(kept.map(({ id }) => id)).size]).toEqual([true, AT_ONCE, 41, 41])
    expect(seen).toHaveLength(41)
  })
  it('and where the model gives no answer to that, the look back goes on', async () => {
    rmSync(join(folder, 'past.json'))
    shelf = numbers(40, 1).map((n) => typed(n))
    const site = live.add('Site')
    let fails = 1
    reads = (answer) => (answer.words === 'One, now.' && fails-- > 0 ? new LookFailed('unreachable') : decided(answer))
    says(site); types(site, 'One, now.')
    clock += HOUR; vi.setSystemTime(clock)
    own = [{ ...decided(typed(1)), id: 'd1-aaa', imported: undefined, agent: 'other', message: 9, t: at(45) } as unknown as Decision]
    await starts()
    await pass(MIN)
    expect([past!.isOver(), kept.length, kept.some((its) => its.words === 'One, now.')]).toEqual([true, 41, true])
  })
  it('nothing runs while nobody types', async () => {
    const site = live.add('Site')
    await starts()
    says(site)
    live.write(site, 'other', 'One.')
    await pass(MIN)
    expect(vi.getTimerCount()).toBe(0)
    types(site, 'One.'); types(site, 'Or two.')
    expect(vi.getTimerCount()).toBe(1)
    await pass(6 * MIN)
    expect([words().length, vi.getTimerCount()]).toEqual([2, 0])
  })
  it('an agent that is gone leaves no mark, once every computer can say so', async () => {
    const [site, docs] = [live.add('Site'), live.add('Docs')]
    await starts()
    for (const agent of [site, docs]) { says(agent); types(agent, 'One.') }
    await pass(6 * MIN)
    expect(Object.keys(file().typed!).sort()).toEqual([docs.id, site.id].sort())
    vi.spyOn(live, 'agents').mockImplementation(() => [live.agent(site.id)!])
    isOff.add('laptop')
    says(site); types(site, 'Two.'); await pass(6 * MIN)
    expect(Object.keys(file().typed!)).toHaveLength(2)
    isOff.clear()
    says(site); types(site, 'Three.'); await pass(6 * MIN)
    expect(Object.keys(file().typed!)).toEqual([site.id])
  })
})
