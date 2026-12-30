/** What Chief never decides by itself, by its words, and by the model's one word on top (final.ts). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FINAL_ONES, SMALL_ONES, waysOf } from '../brain/testing/smallCases.js'
import type { Decision } from '../types.js'
import { cannotBeUndone, isSmall } from './final.js'

const of = (question: string, more: Partial<Decision> = {}): Pick<Decision, 'kind' | 'question' | 'options'> => ({ kind: 'other', question, options: waysOf(question), ...more })
describe('by its words', () => {
  it('holds back nearly all that cannot be taken back, though a look takes it for a small thing', () => {
    const open = FINAL_ONES.filter((one) => !cannotBeUndone(of(one)))
    // The rest is why the model is asked as well: no list holds them all.
    expect(open.length, open.join(' | ')).toBeLessThanOrEqual(13)
    expect(FINAL_ONES.length).toBeGreaterThan(250)
  })
  it.each(['Start deleting the old ones?', 'Is publishing it tonight fine?', 'Merging both, or one?', 'Deploying now, or at six?', 'Shall the old copy be overwritten?', 'Get it shipped?', 'Go on with the deployment?', 'Finish the payment?', 'Have it sent?', 'Đẩy lên luôn không?', 'Đẩy bản mới lên?'])('in every form of such a word: "%s"', (question) => {
    expect(cannotBeUndone(of(question, { options: ['Yes', 'No'] }))).toBe(true)
  })
  it('and hardly any small thing', () => {
    const shut = SMALL_ONES.filter((one) => cannotBeUndone(of(one)))
    expect(shut.length, shut.join(' | ')).toBeLessThanOrEqual(3)
  })
  it('by its kind, in an option that it would not take, and by a sum', () => {
    for (const d of [of('Tidy up?', { kind: 'delete' }), of('Two samples?', { kind: 'spend' }), of('Which one?', { kind: 'ship' }), of('Let it in?', { kind: 'access' }), of('Which one?', { options: ['Keep the draft', 'Publish it'] }), of('The big one?', { options: ['Yes, for $40', 'No'] }), of('Dùng gói này?', { options: ['Có, 200k', 'Không'] })]) expect([d, cannotBeUndone(d)]).toEqual([d, true])
  })
})

describe('by one word of the model', () => {
  const says = (...all: Array<[string, number]>): void => { vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: all.map(([token, chance]) => ({ token, logprob: Math.log(chance) })) }] } }] }))) }
  const asked = (): Promise<boolean> => isSmall({ question: 'Topics or dates?', options: ['Topics', 'Dates'], spoken: 'Topics, or dates?' }, 'I would go by topics.', { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, new AbortController().signal)
  afterEach(() => vi.unstubAllGlobals())
  it('small is only what it is sure of', async () => {
    says(['free', 0.97], ['ask', 0.03])
    expect(await asked()).toBe(true)
    says(['free', 0.8], ['ask', 0.2])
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
