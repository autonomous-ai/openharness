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
const never: Asking = { say: () => later(0, { text: '', ms: 1 }), about: () => later(0, { text: '', ms: 1 }), comes: () => later(0, { text: '', ms: 1 }) } as unknown as Asking

/** The look picked blue. What each of the others says; undefined: there is none, null: it was asked and gave none. */
const picks = async ({ proposed, own, recalled, answersAt, ownIn = 5 }: { proposed?: number | null; own?: OwnPick | null; recalled?: Better | null; answersAt?: number; ownIn?: number }): Promise<{ d: Decision; code: string[]; title?: string; told: Array<number | undefined>; over: Array<{ by: string; pick: number }> }> => {
  steps.clear()
  const fence = reader.add('Fence'), told: Array<number | undefined> = [], asked: string[] = [], over: Array<{ by: string; pick: number }> = []
  const d = decisions.add({ kind: 'design', agent: fence.id, message: reader.write(fence, 'agent', SAID).n, question: 'Paint the fence blue or white?', options: ['Blue', 'White'], facts: [], spoken: 'The fence is dry. Blue or white?', pick: 0, why: 'Blue is brighter.' })
  const better = openBetter({
    reader, decisions, ask: never, trace, log: () => {}, signal: stop.signal,
    picked: (id) => { expect(better.isPicking(id)).toBe(false); const { by, pick } = decisions.get(id)!; over.push({ by, pick }) },
    ...(proposed !== undefined && { proposes: async ({ said, options }) => { asked.push(said, ...options); order.push('proposes'); return proposed ?? undefined } }),
    ...(own !== undefined && { own: async (one) => { told.push(one.proposed); await later(ownIn, 0); order.push('own'); return own ?? undefined } }),
    ...(recalled !== undefined && { recall: async (one) => { told.push(one.proposed); await later(30, 0); order.push('recall'); return recalled ?? undefined } }),
  })
  expect(better.isPicking(d.id)).toBeUndefined()
  better.begin(d)
  if (own !== undefined || recalled !== undefined) expect(better.isPicking(d.id)).toBe(true)
  if (answersAt !== undefined) { await later(answersAt, 0); decisions.close(d.id, 'typed', { call: 1 }) }
  await better.done()
  if (proposed !== undefined) expect(asked).toEqual([SAID, 'Blue', 'White'])
  const step = [...steps.values()].findLast((one) => one.kind === 'decision')
  return { d: decisions.get(d.id)!, code: step?.code ?? [], title: step?.title, told, over }
}
const RECALLED = (pick: number, whyIn = 0): Better => ({ pick, beside: 16, isOther: false, why: () => later(whyIn, pick ? 'The gate is white already.' : 'It hides the dust.') })

it('both that pick are given all that they decided', async () => {
  const fence = reader.add('Fence'), given: Array<[string, string[]]> = []
  const add = (question: string): Decision => decisions.add({ kind: 'design', agent: fence.id, message: reader.write(fence, 'agent', SAID).n, question, options: ['Blue', 'White'], facts: [], spoken: question, pick: 0, why: 'Blue is brighter.' })
  const gate = add('Paint the gate?'), d = add('Paint the fence?')
  const better = openBetter({
    reader, decisions, ask: never, trace, log: () => {}, signal: stop.signal, picked: () => {},
    own: async (_, all) => { given.push(['own', all.map(({ id }) => id)]); return undefined }, recall: async (_, all) => { given.push(['recall', all.map(({ id }) => id)]); return undefined },
  })
  better.begin(d)
  await better.done()
  expect(given.toSorted()).toEqual([['own', [gate.id, d.id]], ['recall', [gate.id, d.id]]])
})
it('what the agent itself proposes is found first, kept, and told to both that pick', async () => {
  const { d, told, code } = await picks({ proposed: 1, own: { pick: 1, sure: 0.83, isOther: false }, recalled: RECALLED(1) })
  expect(d.proposed).toBe(1)
  expect(told).toEqual([1, 1])
  expect(order[0]).toBe('proposes')
  expect(code[0]).toBe('The agent itself proposes "White".')
  expect((await picks({ proposed: -1, own: null, recalled: null })).code).toEqual([])
  expect(decisions.all().at(-1)).toMatchObject({ proposed: -1, pick: 0, why: 'Blue is brighter.' })
  expect((await picks({ proposed: null, recalled: RECALLED(1) })).d).not.toHaveProperty('proposed')
})
it('their own model picks, and recalling has the why where it picks the same', async () => {
  const { d, title, code } = await picks({ proposed: 1, own: { pick: 1, sure: 0.8312, isOther: false }, recalled: RECALLED(1) })
  expect(d).toMatchObject({ pick: 1, by: 'own', sure: 0.83, recalled: 1, why: 'The gate is white already.' })
  // How many were beside the question is kept of recalling's own pick alone (training/dataset.py `recalled`).
  expect(d).not.toHaveProperty('beside')
  expect(title).toBe(`Chief would choose "White" for ${d.id}`)
  expect(code).toEqual(['The agent itself proposes "White".', 'Their own model would take "White", 83% sure.', 'With 16 of their own past calls beside the question Chief\'s model would take the same.', 'The look would have picked "Blue".', 'Why: The gate is white already. They hear it only when they ask.'])
})
it('says where whoever picked finds it likelier that they take none of the options, and each new pick says it anew', async () => {
  const { d, code } = await picks({ own: { pick: 1, sure: 0.3, isOther: true }, recalled: RECALLED(1) })
  expect(d).toMatchObject({ pick: 1, by: 'own', other: true })
  expect(code[0]).toBe('Their own model would take "White", 30% sure, and finds it likelier that they want something else.')
  expect((await picks({ own: null, recalled: { ...RECALLED(1), isOther: true } })).d).toMatchObject({ pick: 1, beside: 16, other: true })
  expect((await picks({ own: { pick: 1, sure: 0.7, isOther: false }, ownIn: 80, recalled: { ...RECALLED(1), isOther: true } })).d).not.toHaveProperty('other')
})
it('is picking until the last one that is asked has picked or failed, and says so once', async () => {
  // Recalling answers after 30 ms, and their own model after that.
  expect((await picks({ own: { pick: 1, sure: 0.7, isOther: false }, ownIn: 80, recalled: RECALLED(1) })).over).toEqual([{ by: 'own', pick: 1 }])
  expect((await picks({ own: null, ownIn: 80, recalled: RECALLED(1) })).over).toEqual([{ by: 'the-model', pick: 1 }])
  // The why of a pick, seconds later, keeps nobody.
  expect((await picks({ recalled: RECALLED(1, 40), answersAt: 50 })).over).toEqual([{ by: 'the-model', pick: 1 }])
  expect((await picks({ own: null, recalled: null })).over).toEqual([{ by: 'the-model', pick: 0 }])
  expect((await picks({})).over).toEqual([{ by: 'the-model', pick: 0 }])
})
it('where nobody else picks the same there is no why, and the look has it where it did', async () => {
  const { d, code } = await picks({ own: { pick: 1, sure: 0.6, isOther: false }, recalled: RECALLED(0) })
  expect(d).toMatchObject({ pick: 1, by: 'own', sure: 0.6, recalled: 0, why: '' })
  expect(code).toEqual(['Their own model would take "White", 60% sure.', 'With 16 of their own past calls beside the question Chief\'s model would take "Blue".', 'The look would have picked "Blue".', 'There is no why: a model of theirs gives none. They hear it only when they ask.'])
  expect((await picks({ own: { pick: 0, sure: 0.9, isOther: false }, recalled: RECALLED(1) })).d).toMatchObject({ pick: 0, by: 'own', recalled: 1, why: 'Blue is brighter.' })
  expect((await picks({ own: { pick: 1, sure: 0.9, isOther: false }, recalled: null })).d).toMatchObject({ pick: 1, by: 'own', why: '' })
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
  const meanwhile = await picks({ own: { pick: 0, sure: 0.7, isOther: false }, ownIn: 80, recalled: RECALLED(1), answersAt: 55 })
  expect(meanwhile.d).toMatchObject({ pick: 1, by: 'the-model', beside: 16, call: 1 })
  const { d } = await picks({ own: { pick: 0, sure: 0.7, isOther: false }, ownIn: 80, recalled: RECALLED(1) })
  expect(d).toMatchObject({ pick: 0, by: 'own', sure: 0.7, recalled: 1, why: 'Blue is brighter.' })
  expect(d).not.toHaveProperty('beside')
  const none = await picks({ own: null, ownIn: 80, recalled: RECALLED(1) })
  expect(none.d).toMatchObject({ pick: 1, by: 'the-model', beside: 16, why: 'The gate is white already.' })
})
it('it is there before recalling is, for who answers at once, and nothing changes once they have', async () => {
  const quick = await picks({ own: { pick: 1, sure: 0.7, isOther: false }, recalled: RECALLED(0), answersAt: 15 })
  expect(quick.d).toMatchObject({ pick: 1, by: 'own', sure: 0.7, why: '', call: 1 })
  expect(quick.d).not.toHaveProperty('recalled')
  const first = await picks({ own: { pick: 1, sure: 0.7, isOther: false }, recalled: RECALLED(1), answersAt: 0 })
  expect(first.d).toMatchObject({ pick: 0, by: 'the-model', why: 'Blue is brighter.', call: 1 })
})

// What comes of it (comes.ts) is written behind the question, so that the read-back waits for nothing.
const GUIDE = 'The guide is finished. Once it is published, anyone can read it. Shall I publish it?'
const comes = async (out: string, { question = 'Publish the guide?', borne = 5, wrote = GUIDE, tongue }: { question?: string; borne?: number; wrote?: string; tongue?: 'vi' } = {}): Promise<{ d: Decision; asked: string[]; looks: string[]; step?: Step }> => {
  steps.clear()
  const docs = reader.add('Docs'), asked: string[] = [], looks: string[] = []
  const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', wrote).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1 })
  const ask = { ...never, comes: async (text: string) => { asked.push(text); return { text: out, ms: 1 } }, borne: async (text: string) => { looks.push(text); return borne } } as unknown as Asking
  const better = openBetter({ reader, decisions, ask, trace, log: () => {}, signal: stop.signal })
  better.begin(d, undefined, tongue && { tongue }); await better.done()
  return { d: decisions.get(d.id)!, asked, looks, step: [...steps.values()].find((one) => one.prompt === 'think-comes') }
}
it('what comes of a yes that cannot be taken back is kept beside it, as its agent told it', async () => {
  const { d, asked, step } = await comes('{"from": "anyone can read it", "comes": "Anyone can read it then."}')
  expect(d.comes).toEqual({ option: 0, said: 'Anyone can read it then.' })
  expect([asked.length, step?.title]).toEqual([1, `What comes of ${d.id}: Anyone can read it then.`])
})
it('and nothing where the agent did not tell it, or the question can be taken back', async () => {
  const none = await comes('{"from": "", "comes": ""}')
  expect([none.d.comes, none.asked.length, none.step?.title]).toEqual([undefined, 1, `Its agent does not say what comes of ${none.d.id}`])
  expect((await comes('{"from": "everybody gets a mail", "comes": "Everybody gets a mail."}')).d).not.toHaveProperty('comes')
  const blue = await comes('{"from": "anyone can read it", "comes": "Anyone can read it."}', { question: 'Use blue for the button?' })
  expect([blue.d.comes, blue.asked]).toEqual([undefined, []])
})
it('in another tongue than its agent wrote a look has to bear it out as well', async () => {
  const out = '{"from": "anyone can read it", "comes": "Lúc đó ai cũng đọc được."}'
  const sure = await comes(out, { question: 'Đăng bản hướng dẫn nhé?', tongue: 'vi' })
  expect([sure.d.comes?.said, sure.looks]).toEqual(['Lúc đó ai cũng đọc được.', [expect.stringMatching(/anyone can read it[^]*The sentence: "Lúc đó ai cũng đọc được\."$/)]])
  expect((await comes(out, { question: 'Đăng bản hướng dẫn nhé?', tongue: 'vi', borne: 1 })).d).not.toHaveProperty('comes')
})

it('says it anew in the language of what they can choose, whatever they wrote last', async () => {
  const sign = reader.add('Sign'), asked: string[] = []
  const d = decisions.add({ kind: 'design', agent: sign.id, message: reader.write(sign, 'agent', 'Bảng hiệu bạc màu rồi. Em sơn lại nhé?').n, question: 'Sơn lại bảng hiệu nhé?', options: ['Có, sơn lại', 'Không, giữ nguyên'], facts: [], spoken: 'Bảng hiệu bạc màu rồi. Em sơn lại nhé?', pick: 0, why: 'Bảng hiệu khó đọc.' })
  const better = openBetter({ reader, decisions, trace, log: () => {}, signal: stop.signal, ask: { ...never, say: async (text: string) => { asked.push(text); return { text: '{"spoken": "Bảng hiệu bạc màu rồi. Sơn lại nhé?", "yes": 0, "no": 1}', ms: 1 } } } as unknown as Asking })
  better.begin(d, undefined, { tongue: 'en' })
  await better.done()
  expect(asked[0]).toContain('Vietnamese')
  expect(asked[0]).not.toContain('English')
  expect(decisions.get(d.id)!.spoken).toBe('Bảng hiệu bạc màu rồi. Sơn lại nhé?')
})
it('and names in other words than theirs, or what a program has on its screen, change no language', async () => {
  const asked: string[] = [], shop = reader.add('Shop')
  const better = openBetter({ reader, decisions, trace, log: () => {}, signal: stop.signal, ask: { ...never, say: async (text: string) => { asked.push(text); return { text: '', ms: 1 } } } as unknown as Asking })
  const has = { kind: 'design' as const, agent: shop.id, facts: [], pick: 0, why: '' }
  better.begin(decisions.add({ ...has, message: reader.write(shop, 'agent', 'Which shop?').n, question: 'Which shop?', options: ['Trần Hưng Đạo', 'Lê Lợi'], spoken: 'The new shop needs a street. Which one?' }), undefined, { tongue: 'en' })
  better.begin(decisions.add({ ...has, message: reader.write(shop, 'agent', 'Dùng gói lưu trữ nào?').n, question: 'Dùng gói lưu trữ nào?', options: ['Open Drive', 'Kho riêng'], spoken: 'Ảnh sắp đầy chỗ rồi. Dùng gói nào?' }), undefined, { tongue: 'en' })
  better.begin(decisions.add({ ...has, message: reader.write(shop, 'agent', 'Which lunch?').n, question: 'Which lunch?', options: ['Phở bò', 'Bún chả'], spoken: 'The kitchen needs a lunch. Which one?' }), undefined, { tongue: 'en' })
  const message = reader.write(shop, 'agent', 'Push?', { state: 'asking', question: { id: 'q1', text: 'Push the new page now?', options: ['Yes, push it', 'No, wait'] } }).n
  better.begin(decisions.add({ ...has, message, question: 'Push the new page now?', options: ['Yes, push it', 'No, wait'], spoken: 'Trang mới xong rồi. Đưa lên nhé?', isShown: true }), undefined, { tongue: 'vi' })
  await better.done()
  expect(asked).toEqual([])
})
