import { beforeEach, describe, expect, it } from 'vitest'
import type { DecideAccess, Decision } from '../types.js'
import { openOwn, ownPick } from './own.js'
import { prompt } from '../brain/prompts.js'
import { orders, OWN_WAY, put } from './recall.js'

const FENCE: Pick<Decision, 'kind' | 't' | 'question' | 'options' | 'facts' | 'spoken' | 'proposed'> = {
  kind: 'design', t: '2026-12-29T09:40:00.000Z', question: 'Paint the fence blue, white or green?', options: ['Blue', 'White', 'Green'], facts: ['Is there paint? For each of them.'], spoken: 'The fence is dry. Blue, white or green?', proposed: 1,
}
type Order = Array<{ role: string; content: string }>

/** Its server: [says] how likely each letter is, by the option that stands there, and [judged] the same by the model that was judged. */
type Says = (letters: Record<string, string>) => Record<string, number>
let asked: Array<{ what: string; orders: Order[] }>, says: Says, judged: Says | undefined, alone: number | null | undefined
const letters = (order: Order): Record<string, string> => Object.fromEntries([...order[1]!.content.split('Options:\n')[1]!.matchAll(/^([A-Z])\. (.*)$/gmu)].map(([, letter, option]) => [letter!, option!]))
const own: DecideAccess = async (what, body) => {
  const its = (body as { asked: Order[] }).asked
  asked.push({ what, orders: its })
  const rows = (by: Says): number[][] => its.map((order) => { const next = by(letters(order)); return Array.from({ length: 26 }, (_, n) => Math.log(next[String.fromCharCode(65 + n)] ?? 1e-6)) })
  return { letters: rows(says), ...(judged && { judged: rows(judged) }), alone }
}
/** So sure of that one, and the rest shared by the others. */
const likes = (one: string, sure: number): Says => (its) => Object.fromEntries(Object.entries(its).map(([letter, option]) => [letter, option === one ? sure : (1 - sure) / (Object.keys(its).length - 1)]))
beforeEach(() => {
  asked = []; alone = undefined; judged = undefined
  // It likes white, wherever white stands.
  says = (its) => Object.fromEntries(Object.entries(its).map(([letter, option]) => [letter, option === 'White' ? 0.7 : 0.1]))
})

it('the options are laid out so that each stands in each place once', () => {
  expect(orders(3)).toEqual([[0, 1, 2], [1, 2, 0], [2, 0, 1]])
})
describe('what it is asked', () => {
  it('is the question as recalling has it, with no past call, what the agent proposes before all other facts, and every order at once', async () => {
    await ownPick(FENCE, own)
    expect(asked.map(({ what }) => what)).toEqual(['pick'])
    const [{ orders: its }] = asked as [typeof asked[number]]
    expect(its.map((order) => order.map(({ role }) => role))).toEqual(Array(4).fill(['system', 'user']))
    expect(its.map(([system]) => system!.content)).toEqual(Array(4).fill(prompt('think-pick')))
    expect(its.map(([, user]) => user!.content)).toEqual(orders(4).map((order) => put(FENCE, [], undefined, order)))
    // Ours is behind theirs, and turns with them: it stands in each place once as well.
    expect(its.map((order) => letters(order))).toEqual([['Blue', 'White', 'Green', OWN_WAY], ['White', 'Green', OWN_WAY, 'Blue'], ['Green', OWN_WAY, 'Blue', 'White'], [OWN_WAY, 'Blue', 'White', 'Green']].map((all) => Object.fromEntries(all.map((one, n) => ['ABCD'[n], one]))))
    expect(its[0]![1]!.content).toMatch(/\nFacts:\n- The agent itself proposes: White\n- Is there paint\? For each of them\.\n/)
    expect(its[0]![1]!.content).not.toMatch(/They chose|What they chose before/)
  })
  it('says that the agent proposes none, and says nothing where nobody asked that', () => {
    expect(put({ ...FENCE, proposed: -1, facts: [] }, [])).toMatch(/\nFacts:\n- The agent itself proposes none of them\nChief says:/)
    expect(put({ ...FENCE, proposed: undefined }, [])).not.toMatch(/itself proposes/)
    expect(put({ ...FENCE, options: ['Blue', `White ${'and white '.repeat(60)}`] }, []).split('\n').find((one) => one.includes('itself proposes'))!.length).toBeLessThan(240)
  })
})
describe('what it picks', () => {
  it('is what it likes best over all orders, and how sure it is of that', async () => {
    expect(await ownPick(FENCE, own)).toEqual({ pick: 1, sure: expect.closeTo(0.7, 5) })
  })
  it('is no letter that it likes for its place', async () => {
    says = (its) => Object.fromEntries(Object.keys(its).map((letter) => [letter, letter === 'A' ? 0.9 : 0.05]))
    expect((await ownPick(FENCE, own))!.sure).toBeCloseTo(1 / 4, 5)
  })
  it('goes by the letters of its options alone', async () => {
    says = (its) => ({ ...Object.fromEntries(Object.entries(its).map(([letter, option]) => [letter, option === 'Green' ? 0.006 : 0.002])), Z: 0.5, E: 0.4 })
    expect(await ownPick(FENCE, own)).toEqual({ pick: 2, sure: expect.closeTo(0.5, 5) })
  })
  it('is never a way of their own: where that is the likeliest it is the best of the others, and not sure enough for anything', async () => {
    says = (its) => Object.fromEntries(Object.entries(its).map(([letter, option]) => [letter, option === OWN_WAY ? 0.7 : option === 'White' ? 0.2 : 0.05]))
    alone = 0.6
    expect(await ownPick(FENCE, own)).toEqual({ pick: 1, sure: expect.closeTo(0.2, 5) })
  })
})
describe('Chief may take it alone, as far as it goes', () => {
  it.each([[0.69, true], [0.71, undefined], [null, undefined], [undefined, undefined]])('where the model that was judged is as sure as the bar, %j: %s', async (from, enough) => {
    alone = from; judged = likes('White', 0.7)
    expect((await ownPick(FENCE, own))!.enough).toBe(enough)
  })
  it('by how sure that one is, and not the one that picks', async () => {
    alone = 0.8
    says = likes('White', 0.95); judged = likes('White', 0.7)
    expect(await ownPick(FENCE, own)).toEqual({ pick: 1, sure: expect.closeTo(0.95, 5) })
    says = likes('White', 0.4); judged = likes('White', 0.9)
    expect(await ownPick(FENCE, own)).toEqual({ pick: 1, sure: expect.closeTo(0.4, 5), enough: true })
  })
  it('only where both pick the same', async () => {
    alone = 0.6
    says = likes('White', 0.9); judged = likes('Green', 0.9)
    expect(await ownPick(FENCE, own)).toEqual({ pick: 1, sure: expect.closeTo(0.9, 5) })
    judged = likes(OWN_WAY, 0.9)
    expect((await ownPick(FENCE, own))!.enough).toBeUndefined()
  })
  const some = Array.from({ length: 26 }, () => -1)
  it.each<[string, unknown]>([
    ['is not there', undefined], ['is null', null], ['has fewer orders', [some, some, some]], ['has fewer letters', [some, some, some, [-1, -2, -3]]], ['has a letter that is no number', [some, some, some, [-1, null, -2, -3]]], ['is no list', 'a page'],
  ])('never where what that one said %s, and the pick stands', async (_what, said) => {
    alone = 0.1
    expect(await ownPick(FENCE, async (...rest) => ({ ...await own(...rest) as object, judged: said }))).toEqual({ pick: 1, sure: expect.closeTo(0.7, 5) })
  })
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
  const all = await Promise.all([ask(FENCE, none.signal), ask(FENCE, stopped.signal), ask({ ...FENCE, options: ['Red'] }, none.signal), ask(FENCE, none.signal), ask(FENCE, none.signal)])
  expect(all.map((one) => one?.pick)).toEqual([1, undefined, undefined, 1, 1])
  expect([most, asked.length]).toEqual([1, 3])
})
describe('there is none', () => {
  const some = Array.from({ length: 26 }, () => -1)
  it.each<[string, unknown]>([
    ['nothing', null], ['no letters', { alone: 0.5 }], ['fewer orders than it was asked', { letters: [some, some, some] }], ['fewer letters than there are options and ours', { letters: [some, some, some, [-1, -2, -3]] }],
    ['a letter that is no number', { letters: [some, some, some, [-1, null, -2, -3]] }], ['a page of somebody\'s', '<html>'],
  ])('where it says %s', async (_what, said) => { expect(await ownPick(FENCE, async () => said)).toBeUndefined() })
  it('where it is not used, or nobody is there', async () => { expect(await ownPick(FENCE, async () => { throw new Error('HTTP_409') })).toBeUndefined() })
  it('where it takes too long, or it is stopped', async () => {
    const waits: DecideAccess = (_what, _body, signal) => new Promise((_, no) => { if (signal.aborted) no(signal.reason as Error); signal.addEventListener('abort', () => no(signal.reason as Error)) })
    expect(await ownPick(FENCE, waits, { timeoutMs: 30 })).toBeUndefined()
    const stop = new AbortController(); stop.abort()
    expect(await ownPick(FENCE, waits, { signal: stop.signal })).toBeUndefined()
  })
  it.each([1, 26])('for %i options, and it is not asked', async (count) => {
    expect(await ownPick({ ...FENCE, options: Array.from({ length: count }, (_, n) => `Colour ${n}`) }, own)).toBeUndefined()
    expect(asked).toEqual([])
  })
})
it('of 25 options there is one, asked in as many orders as there are letters', async () => {
  const options = Array.from({ length: 25 }, (_, n) => (n === 24 ? 'White' : `Colour ${n}`))
  expect((await ownPick({ ...FENCE, options }, own))!.pick).toBe(24)
  expect(asked[0]!.orders).toHaveLength(26)
})
