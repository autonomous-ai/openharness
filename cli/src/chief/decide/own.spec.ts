import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { ownPick, type OwnAccess } from './own.js'
import { prompt } from '../brain/prompts.js'
import { orders, put } from './recall.js'

const FENCE: Pick<Decision, 'kind' | 't' | 'question' | 'options' | 'facts' | 'spoken' | 'proposed'> = {
  kind: 'design', t: '2026-12-29T09:40:00.000Z', question: 'Paint the fence blue, white or green?', options: ['Blue', 'White', 'Green'], facts: ['Is there paint? For each of them.'], spoken: 'The fence is dry. Blue, white or green?', proposed: 1,
}
interface Asked { path: string; auth?: string; pass?: string | string[]; body: { messages: Array<{ role: string; content: string }> } & Record<string, unknown> }

let server: Server, own: OwnAccess, asked: Asked[], says: (letters: Record<string, string>) => Record<string, number> | number, slow: number, bars: Array<number | null>
beforeEach(async () => {
  asked = []; slow = 0; bars = []
  let answered = 0
  // It likes white, wherever white stands.
  says = (letters) => Object.fromEntries(Object.entries(letters).map(([letter, option]) => [letter, option === 'White' ? 0.8 : 0.1]))
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      const one: Asked = { path: request.url!, auth: request.headers.authorization, pass: request.headers['xi-api-key'], body: JSON.parse(body) }
      asked.push(one)
      const letters = Object.fromEntries([...one.body.messages[1]!.content.split('Options:\n')[1]!.matchAll(/^([A-Z])\. (.*)$/gmu)].map(([, letter, option]) => [letter!, option!])), next = says(letters)
      setTimeout(() => {
        if (typeof next === 'number') return response.writeHead(next, { 'content-type': 'application/json' }).end('{"error":"no"}')
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...(bars.length && { alone: bars[answered++ % bars.length] }), choices: [{ logprobs: { content: [{ top_logprobs: Object.entries(next).map(([token, chance]) => ({ token, logprob: Math.log(chance) })) }] } }] }))
      }, slow)
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  own = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key: 'its-own-key' }
})
afterEach(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) })

it('the options are laid out so that each stands in each place once', () => {
  expect(orders(3)).toEqual([[0, 1, 2], [1, 2, 0], [2, 0, 1]])
})
describe('what it is asked', () => {
  it('is the question as recalling has it, with no past call, what the agent proposes before all other facts, and once for each order', async () => {
    await ownPick(FENCE, own)
    expect(asked).toHaveLength(3)
    for (const { path, auth, body } of asked) {
      expect([path, auth]).toEqual(['/v1/chat/completions', 'Bearer its-own-key'])
      expect(body).toMatchObject({ max_tokens: 1, temperature: 0, logprobs: true, messages: [{ role: 'system', content: prompt('think-pick') }, { role: 'user' }] })
      expect(body).not.toHaveProperty('model')
    }
    const texts = asked.map(({ body }) => body.messages[1]!.content)
    expect(new Set(texts)).toEqual(new Set(orders(3).map((order) => put(FENCE, [], undefined, order))))
    expect(texts[0]).toMatch(/\nFacts:\n- The agent itself proposes: White\n- Is there paint\? For each of them\.\n/)
    expect(texts[0]).not.toMatch(/They chose|What they chose before/)
  })
  it('says that the agent proposes none, and says nothing where nobody asked that', () => {
    expect(put({ ...FENCE, proposed: -1, facts: [] }, [])).toMatch(/\nFacts:\n- The agent itself proposes none of them\nChief says:/)
    expect(put({ ...FENCE, proposed: undefined }, [])).not.toMatch(/itself proposes/)
    expect(put({ ...FENCE, options: ['Blue', `White ${'and white '.repeat(60)}`] }, []).split('\n').find((one) => one.includes('itself proposes'))!.length).toBeLessThan(240)
  })
})
describe('what it picks', () => {
  it('is what it likes best over all orders, and how sure it is of that', async () => {
    const found = await ownPick(FENCE, own)
    expect(found!.pick).toBe(1)
    expect(found!.sure).toBeCloseTo(0.8, 5)
  })
  it('is no letter that it likes for its place', async () => {
    says = (letters) => Object.fromEntries(Object.keys(letters).map((letter) => [letter, letter === 'A' ? 0.9 : 0.05]))
    expect((await ownPick(FENCE, own))!.sure).toBeCloseTo(1 / 3, 5)
  })
  it('goes by the letters of its options alone', async () => {
    says = (letters) => ({ ...Object.fromEntries(Object.entries(letters).map(([letter, option]) => [letter, option === 'Green' ? 0.006 : 0.002])), Z: 0.5, The: 0.4, ' a': 0.09 })
    expect(await ownPick(FENCE, own)).toEqual({ pick: 2, sure: expect.closeTo(0.6, 5) })
  })
})
describe('whether Chief may take it alone, as far as it goes', () => {
  it.each([[[0.79], true], [[0.81], undefined], [[null], undefined], [[], undefined]])('where nine in ten were right from %j on: %s', async (from, enough) => {
    bars = from
    expect((await ownPick(FENCE, own))!.enough).toBe(enough)
  })
  it('not where the model changed between two of its answers', async () => {
    bars = [0.5, null, 0.5]
    expect((await ownPick(FENCE, own))!.enough).toBeUndefined()
  })
})
it('shows the relay its own key as well, where that leads there', async () => {
  await ownPick(FENCE, own)
  await ownPick(FENCE, { ...own, pass: 'the-relay' })
  expect(asked.map(({ auth, pass }) => [auth, pass])).toEqual([...Array(3).fill(['Bearer its-own-key', undefined]), ...Array(3).fill(['Bearer its-own-key', 'the-relay'])])
})
describe('there is none', () => {
  it.each([401, 409, 500, 503])('where it answers %s', async (status) => { says = () => status; expect(await ownPick(FENCE, own)).toBeUndefined() })
  it('where one order has no letter of an option', async () => {
    let n = 0
    says = (letters) => (n++ ? Object.fromEntries(Object.keys(letters).map((letter) => [letter, 0.3])) : { The: 0.9, Z: 0.1 })
    expect(await ownPick(FENCE, own)).toBeUndefined()
  })
  it('where nobody is there, it takes too long, or it is stopped', async () => {
    slow = 400
    expect(await ownPick(FENCE, own, { timeoutMs: 60 })).toBeUndefined()
    const stop = new AbortController(); stop.abort()
    expect(await ownPick(FENCE, own, { signal: stop.signal })).toBeUndefined()
    expect(await ownPick(FENCE, { ...own, url: 'http://127.0.0.1:1' })).toBeUndefined()
  })
})
