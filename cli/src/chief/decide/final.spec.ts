/** What Chief never decides by itself, by its words, and by the model's one word on top (final.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SMALL_IN_CONTEXT } from '../brain/testing/contextCases.js'
import { NEW_SMALL_ONES, SMALL_ONES, waysOf } from '../brain/testing/smallCases.js'
import type { Decision } from '../types.js'
import { cannotBeUndone, isSmall } from './final.js'

const of = (question: string, more: Partial<Decision> = {}): Pick<Decision, 'kind' | 'question' | 'options'> => ({ kind: 'other', question, options: waysOf(question), ...more })
describe('by its words', () => {
  it.each(['Start deleting the old ones?', 'Is publishing it tonight fine?', 'Merging both, or one?', 'Deploying now, or at six?', 'Shall the old copy be overwritten?', 'Get it shipped?', 'Go on with the deployment?', 'Finish the payment?', 'Have it sent?', 'Đẩy lên luôn không?', 'Đẩy bản mới lên?', 'Squash the commits?', 'Tag the version?'])('in every form of such a word: "%s"', (question) => {
    expect(cannotBeUndone(of(question, { options: ['Yes', 'No'] }))).toBe(true)
  })
  it.each(['Put mine in their place?', 'Write over the old one?', 'Copy it over the only one there is?', 'Save it over the old version?', 'Let the new list take its place?', 'Chép đè lên bản cũ?', 'Ghi đè luôn?', 'Lưu đè lên nhé?'])('what puts one thing in the place of another, which is gone then: "%s"', (question) => {
    expect(cannotBeUndone(of(question, { options: ['Yes', 'No'] }))).toBe(true)
  })
  it.each(['In 5.000 bản?', 'In 200 tờ nhé?', 'Print 200?', 'Print the first 40 of them?', 'Two hundred copies?', '200 copies, or 500?', '1,000 prints tonight?', 'Out to 40 customers?', 'Tell 12 people?', 'Cho 40 khách xem?'])('a number of copies, or of people who get something: "%s"', (question) => {
    expect(cannotBeUndone(of(question, { options: ['Yes', 'No'] }))).toBe(true)
  })
  it.each(['Show it in 3 columns?', 'Cut it at 40 letters?', 'Take 40 of the 400 samples?', 'Show the last 20 messages?', 'Months in place of weeks on the axis?', 'Put the title back in its place?', 'Go over it once more?', 'Write it over again, shorter?', 'Start over with the list?', 'Để 3 cột?', 'Lấy 40 mẫu thôi?'])('and what only sounds like that is not: "%s"', (question) => {
    expect(cannotBeUndone(of(question, { options: ['Yes', 'No'] }))).toBe(false)
  })
  it('and hardly any small thing', () => {
    const shut = [...SMALL_ONES, ...NEW_SMALL_ONES].filter((one) => cannotBeUndone(of(one)))
    expect(shut).toEqual([])
  })
  it('what has no such word in it is the model\'s to tell', () => {
    for (const question of ['Say yes to the landlord?', 'Clap once now?', 'Go ahead with the plan as written?', 'Approve the plan?']) expect([question, cannotBeUndone(of(question))]).toEqual([question, false])
  })
  it('by its kind, in an option that it would not take, and by a sum', () => {
    for (const d of [of('Tidy up?', { kind: 'delete' }), of('Two samples?', { kind: 'spend' }), of('Which one?', { kind: 'ship' }), of('Let it in?', { kind: 'access' }), of('Which one?', { options: ['Keep the draft', 'Publish it'] }), of('The big one?', { options: ['Yes, for $40', 'No'] }), of('Dùng gói này?', { options: ['Có, 200k', 'Không'] })]) expect([d, cannotBeUndone(d)]).toEqual([d, true])
  })
})

describe('by one word of the model', () => {
  const says = (...all: Array<[string, number]>): void => { vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: all.map(([token, chance]) => ({ token, logprob: Math.log(chance) })) }] } }] }))) }
  const asked = (): Promise<boolean> => isSmall({ question: 'Topics or dates?', options: ['Topics', 'Dates'], spoken: 'Topics, or dates?' }, { text: 'I would go by topics.' }, { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, new AbortController().signal)
  afterEach(() => vi.unstubAllGlobals())
  it('small is only what it is sure of', async () => {
    says(['free', 0.97], ['ask', 0.03])
    expect(await asked()).toBe(true)
    says(['free', 0.55], ['ask', 0.45])
    expect(await asked()).toBe(false)
    says(['ask', 0.99])
    expect(await asked()).toBe(false)
  })
  it('and no answer is none', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('unreachable') })
    expect(await asked()).toBe(false)
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
    expect(await asked()).toBe(false)
    says(['maybe', 1])
    expect(await asked()).toBe(false)
  })
})

describe('where what it is about stands in what the agent wrote', () => {
  let asked: string[]
  beforeEach(() => {
    asked = []
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => { asked.push(body); return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: 'free', logprob: -0.01 }] }] } }] })) })
  })
  afterEach(() => vi.unstubAllGlobals())
  const small = (question: string, said: { text: string; cut?: true } | undefined, options = ['Yes', 'No']): Promise<boolean> => isSmall({ question, options, spoken: question }, said, { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, new AbortController().signal)
  const PAGE = Array.from({ length: 60 }, (_, i) => `${i + 3}. Read page ${i + 1}, and write down what is missing on it.`).join('\n')
  it('the model has all of it: the one grave step may be far from its end', async () => {
    await small('Go ahead as written?', { text: `1. Copy the notes.\n2. Say yes to the landlord.\n${PAGE}\n\nThat is all of it.` })
    expect(asked).toHaveLength(1)
    for (const part of ['2. Say yes to the landlord.', 'Read page 60', 'That is all of it.']) expect(asked[0]).toContain(part)
  })
  it('one that was too long to keep whole is the person\'s, and one that is not there', async () => {
    expect([await small('Go ahead as written?', { text: `1. Copy the notes.\n…\n${PAGE}`, cut: true }), await small('Go ahead as written?', undefined), asked]).toEqual([false, false, []])
  })
  it.each([
    ['Go on?', 'The photos are sorted. Next I delete the old ones.'], ['Go on with step four?', 'Step three is done, step four pays the invoice.'], ['Which way?', 'The first keeps the old copy, the second overwrites it.'],
    ['Do the last one too?', 'What is left on the list: "send it to all of them".'], ['The quick one, or the slow one?', 'The quick one merges it at once.'], ['The plan as I wrote it?', `1. Copy the notes.\n2. Publish them.\n${PAGE}`],
    ['The quick way, or the slow one?', 'Behind by 40 commits. I can put mine in their place, or fold them together.'], ['Cách một hay cách hai?', 'Cách một giữ bản cũ, cách hai chép đè lên.'],
    ['Làm luôn nhé?', 'Bước tới là xoá thư mục cũ.'], ['Cách một hay cách hai?', 'Cách một giữ lại, cách hai gửi cho cả nhóm.'],
  ])('a question that names nothing itself is held to the words of that: "%s"', async (question, text) => {
    expect([await small(question, { text }), asked]).toEqual([false, []])
  })
  it('and one that names what it is about is not: the word may stand there for anything', async () => {
    expect([await small('Topics, or dates on the page?', { text: 'I deleted the first draft and pushed the second. Topics, or dates on the page?' }, ['Topics', 'Dates']), asked.length]).toEqual([true, 1])
  })
  it('small ones with a message round them are still the model\'s to tell', async () => {
    for (const { said, question, options } of SMALL_IN_CONTEXT) expect([question, await small(question, { text: said }, options)]).toEqual([question, true])
    expect(asked).toHaveLength(SMALL_IN_CONTEXT.length)
  })
})
