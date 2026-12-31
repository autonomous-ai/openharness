import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { AT_ONCE, lookAt, LOOKS, readAnswer, type LookAccess } from './look.js'
import { takesKey, whenAsked } from './reason.js'

const yes = {
  asks: 'when it goes live', if_silent: 'it waits', need: 'choice' as const, forbidden_by: '', bring: true, why: 'a release', question: 'Live tonight?', options: ['Tonight', 'After the sale'], pick: 1, pick_why: 'the sale matters more', kind: 'ship' as const,
  spoken: 'The checkout is ready. Live tonight, or after the sale?', facts: ['Is it tested? Yes, every test passes.'],
}

let server: Server | undefined
afterEach(async () => { server?.closeAllConnections(); await new Promise((done) => (server ? server.close(done) : done(undefined))); server = undefined })

type Asked = { headers: Record<string, unknown>; body: { system: string; messages: Array<{ content: string }>; [key: string]: unknown } }
/** A model that answers with what [say] returns for the call: a text, a status, or nothing at all. */
async function model(say: (asked: Asked, n: number) => string | number | undefined | Promise<string | number | undefined>, headers: Record<string, string> = {}): Promise<{ access: LookAccess; asked: Asked[]; keys: string[] }> {
  const asked: Asked[] = []
  const keys = ['first']
  server = createServer((request, response) => {
    let text = ''
    request.on('data', (part) => { text += part }).on('end', () => {
      const one = { headers: request.headers, body: JSON.parse(text) as Asked['body'] }
      asked.push(one)
      void Promise.resolve(say(one, asked.length)).then((said) => {
        if (said === undefined) return
        if (typeof said === 'number') return response.writeHead(said, headers).end('{"error":"secret words"}')
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ content: [{ type: 'thinking', thinking: '{"bring": false}' }, { type: 'text', text: said }] }))
      })
    })
  })
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done))
  return {
    asked, keys,
    access: { baseUrl: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, model: 'a-model', key: async (refused) => { if (refused) keys.push('second'); return keys.at(-1)! } },
  }
}

describe('a look', () => {
  it('asks three times, with room to think, and gives back the three answers', async () => {
    const { access, asked } = await model((_, n) => JSON.stringify(n === 2 ? { asks: '', if_silent: 'nothing', need: 'none', bring: false, why: 'a report' } : yes))
    const { answers, failed } = await lookAt('=== shop\n| Live tonight?', access)
    expect(failed).toEqual([])
    expect(answers.filter((a) => a.bring)).toEqual([yes, yes])
    expect(answers.find((a) => !a.bring)).toEqual({ asks: '', if_silent: 'nothing', need: 'none', forbidden_by: '', bring: false, why: 'a report', question: '', options: [], pick: 0, pick_why: '', kind: 'other', spoken: '', facts: [] })
    expect(asked).toHaveLength(LOOKS)
    expect(asked[0]!.headers).toMatchObject({ 'x-api-key': 'first', authorization: 'Bearer first', 'anthropic-version': '2023-06-01' })
    expect(asked[0]!.body).toMatchObject({ model: 'a-model', max_tokens: 3500, temperature: 0.7, thinking: { type: 'enabled', budget_tokens: 2500 }, messages: [{ role: 'user', content: '=== shop\n| Live tonight?' }] })
    expect(asked[0]!.body.system).toContain('chief of staff')
  })

  it('gives the answers that came, and why the others did not', async () => {
    const { access } = await model((_, n) => (n === 1 ? 'I would bring it.' : n === 2 ? 500 : `Here it is:\n\`\`\`json\n${JSON.stringify(yes)}\n\`\`\``))
    const { answers, failed, runs } = await lookAt('x', access)
    expect(answers).toEqual([yes])
    expect([...failed].sort()).toEqual(['model', 'unreadable'])
    // All that came is there to be read, also what could not be used, with what it thought.
    expect(runs.find((r) => r.failed === 'unreadable')).toEqual({ out: 'I would bring it.', thought: '{"bring": false}', ms: expect.any(Number), failed: 'unreadable' })
    expect(runs.find((r) => r.failed === 'model')).toEqual({ out: '', ms: expect.any(Number), failed: 'model' })
    expect(runs.filter((r) => !r.failed)).toMatchObject([{ thought: '{"bring": false}' }])
  })

  it('gets a new key once when the one it had is refused', async () => {
    const { access, keys } = await model(({ headers }) => (headers['x-api-key'] === 'first' ? 401 : JSON.stringify(yes)))
    expect((await lookAt('x', access)).answers).toHaveLength(LOOKS)
    expect(keys.at(-1)).toBe('second')
    await new Promise((done) => server!.close(done))
    const never = await model(() => 401)
    expect((await lookAt('x', never.access)).failed).toEqual(['refused', 'refused', 'refused'])
    expect(never.asked).toHaveLength(2 * LOOKS)
  })

  it('asks again when the model is busy for a moment, and not when the day is used up', async () => {
    const busy = await model((_, n) => (n <= 2 ? 529 : n === 3 ? 429 : JSON.stringify(yes)), { 'retry-after': '1' })
    expect((await lookAt('x', busy.access)).answers).toHaveLength(LOOKS)
    expect(busy.asked).toHaveLength(6)
    await new Promise((done) => server!.close(done))
    const over = await model(() => 429, { 'x-should-retry': 'false' })
    expect((await lookAt('x', over.access)).failed).toEqual(['used up', 'used up', 'used up'])
    expect(over.asked).toHaveLength(LOOKS)
  })

  // Each was put again every ten seconds until its time was up, as the server said only when it is over (2026-12-31).
  it('a server that asks for hours is asked once, and the plain word tells until when', async () => {
    const over = await model(() => 429, { 'retry-after': '47927' })
    const began = Date.now()
    expect((await lookAt('x', over.access)).failed).toEqual(['used up', 'used up', 'used up'])
    expect(over.asked).toHaveLength(LOOKS)
    const hours: Array<number | undefined> = [], untold = whenAsked((_, till) => { hours.push(till && Math.round((till - began) / 60_000)) })
    const { until } = await takesKey(over.access, true) as { until: number }
    untold()
    // All that watch the model hear it with that, and the word had room for a turn.
    expect([hours, over.asked.at(-1)!.body.max_tokens]).toEqual([[799], 32_000])
    expect(Math.round((until - began) / 60_000)).toBe(799)
  })

  it('stops when it is no longer wanted, and says when nobody is there', async () => {
    const { access } = await model(() => undefined)
    const stop = new AbortController()
    const looking = lookAt('x', access, { signal: stop.signal })
    setImmediate(() => stop.abort())
    expect(await looking).toMatchObject({ answers: [], failed: ['cancelled', 'cancelled', 'cancelled'] })
    expect((await lookAt('x', { ...access, baseUrl: 'http://127.0.0.1:1' })).failed).toEqual(['unreachable', 'unreachable', 'unreachable'])
  })

  it('keeps to 24 calls at once, those of an agent that asks before the rest', async () => {
    let now = 0, most = 0
    const open: Array<() => void> = []
    const { access, asked } = await model(async () => {
      most = Math.max(most, ++now)
      await new Promise<void>((go) => open.push(go))
      now--
      return JSON.stringify(yes)
    })
    const looks = [...Array.from({ length: 10 }, (_, i) => lookAt(`done ${i}`, access)), lookAt('asks', access, { first: true })]
    while (asked.length < LOOKS * looks.length) {
      await new Promise((next) => setTimeout(next, 1))
      if (open.length === Math.min(AT_ONCE, LOOKS * looks.length - (asked.length - open.length))) open.shift()!()
    }
    while (now) { open.shift()?.(); await new Promise((next) => setTimeout(next, 1)) }
    await Promise.all(looks)
    expect(most).toBe(AT_ONCE)
    // The first 24 were under way; then the one that asks, before the two that came earlier.
    expect(asked.slice(AT_ONCE, AT_ONCE + LOOKS).map((a) => a.body.messages[0]!.content)).toEqual(['asks', 'asks', 'asks'])
  })
})

describe('an answer', () => {
  it('is no breach where the same words answer the question', () => {
    const rule = 'Never ask me about branches that are already merged. Just delete them.'
    const of = (answered: string, forbidden_by: string, need = 'forbidden') => readAnswer(JSON.stringify({ ...yes, need, answered, forbidden_by }))!.bring
    expect([of(rule, rule), of(rule, 'just delete them'), of('Just delete them!', rule)]).toEqual([false, false, false])
    // What they forbade is one thing, and what they said about another is no answer to it.
    expect([of('', 'Don\'t touch the payment code'), of('Fix it on the invoice page', 'Don\'t touch the payment code'), of(rule, '', 'choice')]).toEqual([true, true, true])
  })

  it('is read out of what is around it, and is none without a yes or a no', () => {
    expect(readAnswer(`Sure. ${JSON.stringify(yes)} Done.`)).toEqual(yes)
    expect(readAnswer('{"bring": true, "why": 3, "options": "a", "pick": "1", "facts": [1, "Two? Yes."]}')).toEqual({ asks: '', if_silent: '', need: 'choice', forbidden_by: '', bring: true, why: '', question: '', options: [], pick: 0, pick_why: '', kind: 'other', spoken: '', facts: ['Two? Yes.'] })
    // To bring it, it has to say what for, of the needs there are.
    expect(readAnswer('{"bring": true, "need": "none"}')!.bring).toBe(false)
    expect(readAnswer('{"bring": true, "need": "they would want a say"}')!.bring).toBe(false)
    expect(readAnswer('{"bring": true, "need": "Hands"}')).toMatchObject({ bring: true, need: 'hands' })
    for (const none of ['', 'no', '{"bring": "yes"}', '{"bring": true', '[]', 'null']) expect(readAnswer(none)).toBeUndefined()
  })
})
