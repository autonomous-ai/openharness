import { beforeEach, describe, expect, it } from 'vitest'
import type { DecideAccess, Decision } from '../types.js'
import { openOwn, ownPick } from './own.js'
import { prompt } from '../brain/prompts.js'
import { beside, orders, OWN_WAY, put } from './recall.js'

const FENCE: Pick<Decision, 'kind' | 't' | 'question' | 'options' | 'facts' | 'spoken' | 'proposed'> = {
  kind: 'design', t: '2026-12-29T09:40:00.000Z', question: 'Paint the fence blue, white or green?', options: ['Blue', 'White', 'Green'], facts: ['Is there paint? For each of them.'], spoken: 'The fence is dry. Blue, white or green?', proposed: 1,
}
type Order = Array<{ role: string; content: string }>

/** Its server: [says] how likely each letter is, by the option that stands there. */
type Says = (letters: Record<string, string>) => Record<string, number>
let asked: Array<{ what: string; orders: Order[] }>, says: Says
const letters = (order: Order): Record<string, string> => Object.fromEntries([...order[1]!.content.split('Options:\n')[1]!.matchAll(/^([A-Z])\. (.*)$/gmu)].map(([, letter, option]) => [letter!, option!]))
const own: DecideAccess = async (what, body) => {
  const its = (body as { asked: Order[] }).asked
  asked.push({ what, orders: its })
  const rows = (by: Says): number[][] => its.map((order) => { const next = by(letters(order)); return Array.from({ length: 26 }, (_, n) => Math.log(next[String.fromCharCode(65 + n)] ?? 1e-6)) })
  return { letters: rows(says) }
}
beforeEach(() => {
  asked = []
  // It likes white, wherever white stands.
  says = (its) => Object.fromEntries(Object.entries(its).map(([letter, option]) => [letter, option === 'White' ? 0.7 : 0.1]))
})

it('the options are laid out so that each stands in each place once', () => {
  expect(orders(3)).toEqual([[0, 1, 2], [1, 2, 0], [2, 0, 1]])
})
describe('what it is asked', () => {
  it('is the question as recalling has it, nothing before it where they have no past call, what the agent proposes before all other facts, and every order at once', async () => {
    await ownPick(FENCE, [], [], own)
    expect(asked.map(({ what }) => what)).toEqual(['pick'])
    const [{ orders: its }] = asked as [typeof asked[number]]
    expect(its.map((order) => order.map(({ role }) => role))).toEqual(Array(4).fill(['system', 'user']))
    expect(its.map(([system]) => system!.content)).toEqual(Array(4).fill(prompt('think-pick')))
    expect(its.map(([, user]) => user!.content)).toEqual(orders(4).map((order) => put(FENCE, '', undefined, order)))
    // Ours is behind theirs, and turns with them: it stands in each place once as well.
    expect(its.map((order) => letters(order))).toEqual([['Blue', 'White', 'Green', OWN_WAY], ['White', 'Green', OWN_WAY, 'Blue'], ['Green', OWN_WAY, 'Blue', 'White'], [OWN_WAY, 'Blue', 'White', 'Green']].map((all) => Object.fromEntries(all.map((one, n) => ['ABCD'[n], one]))))
    expect(its[0]![1]!.content).toMatch(/\nFacts:\n- The agent itself proposes: White\n- Is there paint\? For each of them\.\n/)
    expect(its[0]![1]!.content).not.toMatch(/They took|What they chose before/)
  })
  it('has what they decided before in front of it, as recalling has it, the same in every order', async () => {
    const at = (id: string, called: string, more: Partial<Decision> = {}): Decision => ({ id, t: called, kind: 'design', agent: 'a', machine: 'm', message: 1, question: `Paint the ${id}?`, options: ['Blue', 'White'], facts: [], spoken: 'Shall I?', pick: 0, why: '', by: 'm', proposed: 0, call: 1, words: 'white, please', how: 'said', called, ...more }) as Decision
    const all = [at('gate', '2026-12-20T09:00:00.000Z'), at('door', '2026-12-29T09:00:00.000Z', { call: 0 }), at('later', '2026-12-29T09:41:00.000Z')], wrote = [{ at: '2026-12-29T09:30:00.000Z', to: 'garden', text: 'no paint before the weekend' }], before = beside(FENCE, all, wrote)
    expect(before.count).toBe(2)
    expect(await openOwn(own)(FENCE, all, wrote, new AbortController().signal)).toMatchObject({ pick: 1 })
    const texts = asked[0]!.orders.map(([, user]) => user!.content)
    expect(texts).toEqual(orders(4).map((order) => before.text + put(FENCE, '', undefined, order)))
    expect(texts[0]).toContain('- Paint the gate? Proposed: Blue. They took: White. "white, please"\n')
    expect(texts[0]).toContain('What they decided last, the newest last:\n\n- Paint the door? Proposed: Blue. They took: as proposed. "white, please"\n\nWhat they wrote last to their agents, the newest last:\n\n- To garden: "no paint before the weekend"\n\nWhat they are asked now:\n\nKind: design\n')
    expect(texts.join('\n')).not.toContain('the later')
  })
  it('says that the agent proposes none, and says nothing where nobody asked that', () => {
    expect(put({ ...FENCE, proposed: -1, facts: [] }, '')).toMatch(/\nFacts:\n- The agent itself proposes none of them\nChief says:/)
    expect(put({ ...FENCE, proposed: undefined }, '')).not.toMatch(/itself proposes/)
    expect(put({ ...FENCE, options: ['Blue', `White ${'and white '.repeat(60)}`] }, '').split('\n').find((one) => one.includes('itself proposes'))!.length).toBeLessThan(240)
  })
})
describe('what it picks', () => {
  it('is what it likes best over all orders, and how sure it is of that', async () => {
    expect(await ownPick(FENCE, [], [], own)).toEqual({ pick: 1, sure: expect.closeTo(0.7, 5), isOther: false })
  })
  it('is no letter that it likes for its place', async () => {
    says = (its) => Object.fromEntries(Object.keys(its).map((letter) => [letter, letter === 'A' ? 0.9 : 0.05]))
    expect((await ownPick(FENCE, [], [], own))!.sure).toBeCloseTo(1 / 4, 5)
  })
  it('goes by the letters of its options alone', async () => {
    says = (its) => ({ ...Object.fromEntries(Object.entries(its).map(([letter, option]) => [letter, option === 'Green' ? 0.006 : 0.002])), Z: 0.5, E: 0.4 })
    expect(await ownPick(FENCE, [], [], own)).toEqual({ pick: 2, sure: expect.closeTo(0.5, 5), isOther: false })
  })
  it('is never a way of their own: where that is the likeliest it is the best of the others, and says so', async () => {
    says = (its) => Object.fromEntries(Object.entries(its).map(([letter, option]) => [letter, option === OWN_WAY ? 0.7 : option === 'White' ? 0.2 : 0.05]))
    expect(await ownPick(FENCE, [], [], own)).toEqual({ pick: 1, sure: expect.closeTo(0.2, 5), isOther: true })
    // One option likelier than that is enough, whatever the others share.
    says = (its) => Object.fromEntries(Object.entries(its).map(([letter, option]) => [letter, option === OWN_WAY ? 0.35 : option === 'White' ? 0.4 : 0.125]))
    expect(await ownPick(FENCE, [], [], own)).toMatchObject({ pick: 1, isOther: false })
  })
})
it('what an older server says of a bar is not read', async () => {
  expect(await ownPick(FENCE, [], [], async (...rest) => ({ ...await own(...rest) as object, judged: [[0]], alone: 0.1 }))).toEqual({ pick: 1, sure: expect.closeTo(0.7, 5), isOther: false })
})
it('is asked one after the other, however many decisions come at once', async () => {
  let now = 0, most = 0
  const ask = openOwn(async (...rest) => {
    most = Math.max(most, ++now)
    await new Promise((done) => setTimeout(done, 5))
    now--
    return own(...rest)
  })
  const none = new AbortController(), stopped = new AbortController(); stopped.abort()
  const all = await Promise.all([ask(FENCE, [], [], none.signal), ask(FENCE, [], [], stopped.signal), ask({ ...FENCE, options: ['Red'] }, [], [], none.signal), ask(FENCE, [], [], none.signal), ask(FENCE, [], [], none.signal)])
  expect(all.map((one) => one?.pick)).toEqual([1, undefined, undefined, 1, 1])
  expect([most, asked.length]).toEqual([1, 3])
})
describe('there is none', () => {
  const some = Array.from({ length: 26 }, () => -1)
  it.each<[string, unknown]>([
    ['nothing', null], ['no letters', { way: 'sft' }], ['fewer orders than it was asked', { letters: [some, some, some] }], ['fewer letters than there are options and ours', { letters: [some, some, some, [-1, -2, -3]] }],
    ['a letter that is no number', { letters: [some, some, some, [-1, null, -2, -3]] }], ['a page of somebody\'s', '<html>'],
  ])('where it says %s', async (_what, said) => { expect(await ownPick(FENCE, [], [], async () => said)).toBeUndefined() })
  it('where it is not used, or nobody is there', async () => { expect(await ownPick(FENCE, [], [], async () => { throw new Error('HTTP_409') })).toBeUndefined() })
  it('where it takes too long, or it is stopped', async () => {
    const waits: DecideAccess = (_what, _body, signal) => new Promise((_, no) => { if (signal.aborted) no(signal.reason as Error); signal.addEventListener('abort', () => no(signal.reason as Error)) })
    expect(await ownPick(FENCE, [], [], waits, { timeoutMs: 30 })).toBeUndefined()
    const stop = new AbortController(); stop.abort()
    expect(await ownPick(FENCE, [], [], waits, { signal: stop.signal })).toBeUndefined()
  })
  it.each([1, 26])('for %i options, and it is not asked', async (count) => {
    expect(await ownPick({ ...FENCE, options: Array.from({ length: count }, (_, n) => `Colour ${n}`) }, [], [], own)).toBeUndefined()
    expect(asked).toEqual([])
  })
})
it('of 25 options there is one, asked in as many orders as there are letters', async () => {
  const options = Array.from({ length: 25 }, (_, n) => (n === 24 ? 'White' : `Colour ${n}`))
  expect((await ownPick({ ...FENCE, options }, [], [], own))!.pick).toBe(24)
  expect(asked[0]!.orders).toHaveLength(26)
})
