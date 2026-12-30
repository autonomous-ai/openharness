import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { Decision, Step, Trace } from '../types.js'
import { openBetter } from './better.js'
import { openDecisions, type Decisions } from './decisions.js'
import type { Asking } from './look.js'
import type { OwnPick } from '../decide/own.js'
import type { Better } from '../decide/recall.js'
import { FakeReader, folder } from './testing/fakes.js'

const SAID = 'The fence is dry. I would paint it white, as the gate is. Shall I?'
let reader: FakeReader, decisions: Decisions, steps: Map<string, Step>, stop: AbortController, order: string[]
beforeEach(async () => {
  reader = new FakeReader(); steps = new Map(); stop = new AbortController(); order = []
  decisions = await openDecisions({ book: new Book(folder()), reader, model: 'the-model', log: () => {} })
})
afterEach(() => { stop.abort(); decisions.stop() })
const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const later = <T>(ms: number, value: T): Promise<T> => new Promise((done) => setTimeout(done, ms, value))
const never: Asking = { say: () => later(0, { text: '', ms: 1 }), about: () => later(0, { text: '', ms: 1 }) } as unknown as Asking

/** The look picked blue. What each of the others says; undefined: there is none, null: it was asked and gave none. */
const picks = async ({ proposed, own, recalled, answersAt, ownIn = 5 }: { proposed?: number | null; own?: OwnPick | null; recalled?: Better | null; answersAt?: number; ownIn?: number }): Promise<{ d: Decision; code: string[]; title?: string; told: Array<number | undefined> }> => {
  steps.clear()
  const fence = reader.add('Fence'), told: Array<number | undefined> = [], asked: string[] = []
  const d = decisions.add({ kind: 'design', agent: fence.id, message: reader.write(fence, 'agent', SAID).n, question: 'Paint the fence blue or white?', options: ['Blue', 'White'], facts: [], spoken: 'The fence is dry. Blue or white?', pick: 0, why: 'Blue is brighter.' })
  const better = openBetter({
    reader, decisions, ask: never, trace, log: () => {}, signal: stop.signal,
    ...(proposed !== undefined && { proposes: async ({ said, options }) => { asked.push(said, ...options); order.push('proposes'); return proposed ?? undefined } }),
    ...(own !== undefined && { own: async (one) => { told.push(one.proposed); await later(ownIn, 0); order.push('own'); return own ?? undefined } }),
    ...(recalled !== undefined && { recall: async (one) => { told.push(one.proposed); await later(30, 0); order.push('recall'); return recalled ?? undefined } }),
  })
  better.begin(d)
  if (answersAt !== undefined) { await later(answersAt, 0); decisions.close(d.id, 'typed', { call: 1 }) }
  await better.done()
  if (proposed !== undefined) expect(asked).toEqual([SAID, 'Blue', 'White'])
  const step = [...steps.values()].findLast((one) => one.kind === 'decision')
  return { d: decisions.get(d.id)!, code: step?.code ?? [], title: step?.title, told }
}
const RECALLED = (pick: number, whyIn = 0): Better => ({ pick, beside: 16, why: () => later(whyIn, pick ? 'The gate is white already.' : 'It hides the dust.') })

it('what the agent itself proposes is found first, kept, and told to both that pick', async () => {
  const { d, told, code } = await picks({ proposed: 1, own: { pick: 1, sure: 0.83 }, recalled: RECALLED(1) })
  expect(d.proposed).toBe(1)
  expect(told).toEqual([1, 1])
  expect(order[0]).toBe('proposes')
  expect(code[0]).toBe('The agent itself proposes "White".')
  expect((await picks({ proposed: -1, own: null, recalled: null })).code).toEqual([])
  expect(decisions.all().at(-1)).toMatchObject({ proposed: -1, pick: 0, why: 'Blue is brighter.' })
  expect((await picks({ proposed: null, recalled: RECALLED(1) })).d).not.toHaveProperty('proposed')
})
it('their own model picks, and recalling has the why where it picks the same', async () => {
  const { d, title, code } = await picks({ proposed: 1, own: { pick: 1, sure: 0.8312 }, recalled: RECALLED(1) })
  expect(d).toMatchObject({ pick: 1, by: 'own', sure: 0.83, recalled: 1, why: 'The gate is white already.' })
  // What was beside the question is told of recalling's own pick alone: this one was made with none.
  expect(d).not.toHaveProperty('beside')
  expect(title).toBe(`Chief would choose "White" for ${d.id}`)
  expect(code).toEqual(['The agent itself proposes "White".', 'Their own model would take "White", 83% sure.', 'With 16 of their own past calls beside the question Chief\'s model would take the same.', 'The look would have picked "Blue".', 'Why: The gate is white already. They hear it only when they ask.'])
})
it('says whether that was sure enough for Chief to take it alone', async () => {
  const { d, code } = await picks({ own: { pick: 1, sure: 0.9, enough: true }, recalled: RECALLED(1) })
  expect(d).toMatchObject({ pick: 1, by: 'own', enough: true })
  expect(code[0]).toBe('Their own model would take "White", 90% sure: as sure as of those that it has nine in ten right of.')
  expect((await picks({ own: { pick: 1, sure: 0.9 }, recalled: RECALLED(1) })).d).not.toHaveProperty('enough')
  expect((await picks({ own: null, recalled: RECALLED(1) })).d).not.toHaveProperty('enough')
})
it('where nobody else picks the same there is no why, and the look has it where it did', async () => {
  const { d, code } = await picks({ own: { pick: 1, sure: 0.6 }, recalled: RECALLED(0) })
  expect(d).toMatchObject({ pick: 1, by: 'own', sure: 0.6, recalled: 0, why: '' })
  expect(code).toEqual(['Their own model would take "White", 60% sure.', 'With 16 of their own past calls beside the question Chief\'s model would take "Blue".', 'The look would have picked "Blue".', 'There is no why: a model of theirs gives none. They hear it only when they ask.'])
  expect((await picks({ own: { pick: 0, sure: 0.9 }, recalled: RECALLED(1) })).d).toMatchObject({ pick: 0, by: 'own', recalled: 1, why: 'Blue is brighter.' })
  expect((await picks({ own: { pick: 1, sure: 0.9 }, recalled: null })).d).toMatchObject({ pick: 1, by: 'own', why: '' })
})
it('without one, or where it gives none, all is as it was', async () => {
  for (const own of [undefined, null]) {
    const { d, code } = await picks({ own, recalled: RECALLED(1) })
    expect(d).toMatchObject({ pick: 1, by: 'the-model', beside: 16, why: 'The gate is white already.' })
    for (const field of ['sure', 'recalled']) expect(d).not.toHaveProperty(field)
    expect(code).toEqual([...(own === null ? ['Their own model gave none.'] : []), 'It read 16 of their own past calls beside the question. They hear it only when they ask.', 'The look would have picked "Blue".', 'Why: The gate is white already.'])
  }
})
it('what recalling picks is there before its why is', async () => {
  const { d } = await picks({ recalled: RECALLED(1, 40), answersAt: 50 })
  expect(d).toMatchObject({ pick: 1, by: 'the-model', beside: 16, why: '', call: 1 })
})
it('a slow model of their own has nobody wait: what recalling picks stands until it comes', async () => {
  const meanwhile = await picks({ own: { pick: 0, sure: 0.7 }, ownIn: 80, recalled: RECALLED(1), answersAt: 55 })
  expect(meanwhile.d).toMatchObject({ pick: 1, by: 'the-model', beside: 16, call: 1 })
  const { d } = await picks({ own: { pick: 0, sure: 0.7 }, ownIn: 80, recalled: RECALLED(1) })
  expect(d).toMatchObject({ pick: 0, by: 'own', sure: 0.7, recalled: 1, why: 'Blue is brighter.' })
  expect(d).not.toHaveProperty('beside')
  const none = await picks({ own: null, ownIn: 80, recalled: RECALLED(1) })
  expect(none.d).toMatchObject({ pick: 1, by: 'the-model', beside: 16, why: 'The gate is white already.' })
})
it('it is there before recalling is, for who answers at once, and nothing changes once they have', async () => {
  const quick = await picks({ own: { pick: 1, sure: 0.7 }, recalled: RECALLED(0), answersAt: 15 })
  expect(quick.d).toMatchObject({ pick: 1, by: 'own', sure: 0.7, why: '', call: 1 })
  expect(quick.d).not.toHaveProperty('recalled')
  const first = await picks({ own: { pick: 1, sure: 0.7 }, recalled: RECALLED(1), answersAt: 0 })
  expect(first.d).toMatchObject({ pick: 0, by: 'the-model', why: 'Blue is brighter.', call: 1 })
})
