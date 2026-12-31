import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Decision, PastAnswer, Step, Trace } from '../types.js'
import { LookFailed, type LookAccess } from '../brain/reason.js'
import { AT_ONCE, openPast, PAGE, type Past } from './past.js'
import { LOOK, markOf, type None, pastId } from './read.js'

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
let reads: (answer: PastAnswer) => Decision | Decision[] | None | Error, seen: number[], under: Array<{ n: number; go(): void }>, most: number, isHeld: boolean
let past: Past | undefined
const decided = (answer: PastAnswer, place = 0): Decision => ({ id: pastId(answer, place), t: answer.at, called: answer.at, kind: 'design', agent: answer.agent, machine: answer.machine, message: 0, question: 'Which way?', options: ['One', 'Two'], facts: [], spoken: '', pick: -1, why: '', by: 'm', call: 0, words: answer.words, how: 'typed', imported: true })
/** The same as an older way of reading brought it in. */
const older = (answer: PastAnswer, more: Partial<Decision> = {}): Decision => ({ ...decided(answer), id: `p2-${markOf(answer)}`, read: 0.97, ...more })
const numberOf = ({ agent }: Pick<PastAnswer, 'agent'>): number => Number(agent.slice(1))

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'chief-past-'))
  shelf = numbers(40, 1).map((n) => typed(n)); isOff = new Set(); neverGives = new Set(); asked = []; kept = []; own = []; tookBack = []; logs = []; steps = []; told = 0; pace = 'usual'; forgot = undefined
  reads = decided; seen = []; under = []; most = 0; isHeld = false; past = undefined
})
afterEach(async () => { await past?.close(); rmSync(folder, { recursive: true, force: true }) })

function open(more: { againMs?: number; soonMs?: number } = {}): void {
  past = openPast({
    book: { folder, get forgot() { return forgot as never } }, access: {} as LookAccess, log: (line) => logs.push(line), trace: ((step) => { steps.push(step); return 's' }) as Trace, pace: () => pace, told: () => { told++ },
    decisions: { all: () => own, past: () => kept, bringIn: (d) => { kept.push(d) }, takeBack: (id) => { tookBack.push(id); kept = kept.filter((d) => d.id !== id) } },
    reader: {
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
      seen.push(numberOf(answer))
      if (isHeld) await new Promise<void>((go) => { const one = { n: numberOf(answer), go: () => { under = under.filter((other) => other !== one); go() } }; under.push(one); most = Math.max(most, under.length); signal.addEventListener('abort', one.go) })
      if (signal.aborted) throw new LookFailed('cancelled')
      const found = reads(answer)
      if (found instanceof Error) throw found
      return typeof found === 'string' || Array.isArray(found) ? found : [found]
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
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: LOOK, began: new Date().toISOString(), looked: 30_000, machines: {} }))
    open()
    await isDone()
    expect(seen).toEqual(numbers(3 * PAGE, 1))
    expect(kept).toHaveLength(4_000 + 3 * PAGE)
    expect(asked.filter(({ machine }) => machine === 'desk')).toHaveLength(3)
  })
  it('on from where one stopped that had thought it was enough', async () => {
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: LOOK, began: new Date().toISOString(), looked: 10_000, machines: { desk: at(31), laptop: at(30) }, isOver: true }))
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

  it('has four read at once while the model is as fast as ever, one while nobody can tell, and none while it is slow', async () => {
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
    expect([most, seen.length, new Set(seen).size, logs.length]).toEqual([4, 40, 40, 1])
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
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: LOOK, began: new Date(Date.now() - 8 * 86_400_000).toISOString(), looked: 0, machines: {} }))
    open()
    await isDone()
    expect(found()).toEqual(numbers(40, 1).filter((n) => n % 3))
  })
  it('and one that only reads yet is waited for, so that the newest of all come first', async () => {
    neverGives.add('laptop')
    open()
    await vi.waitFor(() => { expect(asked.some(({ machine }) => machine === 'laptop')).toBe(true) })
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
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: LOOK, began: new Date(Date.now() - 8 * 86_400_000).toISOString(), looked: 0, machines: {} }))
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
  it('and looks at all of it where the other was of before', async () => {
    kept = numbers(40, 21).map((n) => older(typed(n), { on: 'bbbbbbbb' }))
    open()
    await isDone()
    expect(seen).toEqual(numbers(40, 1))
    expect(found()).toEqual(numbers(40, 1))
  })
})

describe('what an older way of reading brought in', () => {
  const ids = (): string[] => kept.map(({ id }) => id).sort()
  it('goes as its own answer is read anew, also where nothing comes of that, and nothing else does', async () => {
    const byHand = { ...decided(typed(50)), id: 'p001' }, gone = older(typed(60))
    kept = [older(typed(12)), { ...older(typed(13)), id: `p${markOf(typed(13))}` }, older(typed(14)), byHand, gone]
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: '2.1', began: new Date().toISOString(), looked: 40, machines: { desk: 'all', laptop: 'all' }, isAll: true }))
    // Not all at once: until its turn comes it is what Chief goes by.
    reads = (answer) => {
      const n = numberOf(answer)
      if (n === 13) expect(ids()).toContain(`p${markOf(typed(13))}`)
      return n === 14 ? 'settles nothing' : n === 12 ? [decided(answer), decided(answer, 1)] : decided(answer)
    }
    open()
    expect(past!.isOver()).toBe(false)
    await isDone()
    expect(tookBack).toEqual([`p2-${markOf(typed(14))}`, `p${markOf(typed(13))}`, `p2-${markOf(typed(12))}`])
    expect(ids()).toEqual([byHand.id, gone.id, pastId(typed(12), 1), ...numbers(40, 1).filter((n) => n !== 14).map((n) => pastId(typed(n), 0))].sort())
    expect(JSON.parse(readFileSync(join(folder, 'past.json'), 'utf8'))).toMatchObject({ pass: LOOK, isAll: true })
    // And that is the last time.
    await past!.close()
    const before = seen.length
    open()
    expect(past!.isOver()).toBe(true)
    await past!.close()
    expect(seen).toHaveLength(before)
  })
  it('goes for a copy of the session on another computer too, and one of another question of a form does not', async () => {
    const form = (question: string) => ({ form: { question, options: [] }, words: 'One' })
    shelf = [typed(20), typed(21, form('Which?'))]
    const copies = [typed(20, { agent: 's900', machine: 'laptop' }), typed(21, { agent: 's901', ...form('Which?') })].map((one) => older(one, { question: one.form?.question ?? 'Which way?' }))
    const others = [typed(21, { agent: 's902', ...form('When?') })].map((one) => older(one, { question: 'When?' }))
    kept = [...copies, ...others]
    open()
    await isDone()
    expect(new Set(tookBack)).toEqual(new Set(copies.map(({ id }) => id)))
    expect(ids()).toEqual([others[0]!.id, pastId(typed(20), 0), pastId(typed(21, form('Which?')), 0)].sort())
  })
  it('stays where the model fails at its answer three times', async () => {
    kept = [older(typed(7)), older(typed(8))]
    reads = (answer) => (numberOf(answer) === 7 ? new LookFailed('model') : decided(answer))
    open()
    await isDone()
    expect(seen.filter((n) => n === 7)).toHaveLength(3)
    expect(tookBack).toEqual([`p2-${markOf(typed(8))}`])
    expect(found()).toEqual(numbers(40, 1))
  })
  it('goes on being read anew after a restart in the middle', async () => {
    kept = numbers(40, 1).map((n) => older(typed(n)))
    isHeld = true
    open()
    while (seen.length < 12) { await vi.waitFor(() => { expect(under.length).toBeGreaterThan(0) }); under[0]!.go() }
    await past!.close()
    const had = tookBack.length
    expect([had > 0, kept.length, found()]).toEqual([true, 40, numbers(40, 1)])
    isHeld = false
    open()
    await isDone()
    expect(ids()).toEqual(numbers(40, 1).map((n) => pastId(typed(n), 0)).sort())
    expect([tookBack.length, new Set(tookBack).size]).toEqual([40, 40])
  })
})

it('says since when it is over, after a restart too', async () => {
  const from = Date.now()
  open()
  expect(past!.ended()).toBeUndefined()
  await isDone()
  const at = past!.ended()!
  expect(Date.parse(at)).toBeGreaterThanOrEqual(from)
  await past!.close()
  open()
  expect(past!.ended()).toBe(at)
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
