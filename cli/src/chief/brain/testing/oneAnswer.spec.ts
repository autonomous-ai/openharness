import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ONE_MODEL, ONE_QUESTION, openOneAnswer, type OneAnswer } from './oneAnswer.js'

const KEY = 'the-real-key'
const WHOLE = 'event: content_block_delta\ndata: Blue.\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n'
let gives: string, upstream: Server, came: Array<{ url: string; headers: IncomingHttpHeaders; body: string }>, status: number, relay: OneAnswer, said: string[]
beforeEach(async () => {
  came = []
  said = []
  status = 200
  gives = WHOLE
  upstream = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      came.push({ url: request.url!, headers: request.headers, body })
      response.writeHead(status, { 'content-type': 'text/event-stream' }).end(status === 200 ? gives : `no: ${KEY}`)
    })
  })
  await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done))
  relay = await openOneAnswer({ baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/root`, key: async () => KEY, log: (line) => said.push(line) })
})
afterEach(async () => { await relay.close(); upstream.closeAllConnections(); await new Promise((done) => upstream.close(done)) })
const question = (more: object = {}) => ({ model: ONE_MODEL, max_tokens: 1_000, stream: true, system: 'Answer in one short sentence.', messages: [{ role: 'user', content: [{ type: 'text', text: ONE_QUESTION }] }], ...more })
const ask = (body: unknown = question(), way = '/v1/messages?beta=true', method = 'POST') => fetch(`${relay.url}${way}`, { method, headers: { 'x-api-key': 'made-up-key', authorization: 'Bearer made-up-key', cookie: 'theirs' }, ...(method === 'POST' && { body: JSON.stringify(body) }) })

it('gives the one question with the key of this computer, and the answer back', async () => {
  const answer = await ask()
  expect([answer.status, await answer.text(), await relay.ended]).toEqual([200, WHOLE, true])
  expect(came).toMatchObject([{ url: '/root/v1/messages', headers: { 'x-api-key': KEY, authorization: `Bearer ${KEY}` } }])
  expect(JSON.stringify(came)).not.toMatch(/made-up-key|theirs/)
  expect(said).toEqual(['answered: the model server gave one whole answer'])
})

it.each([['an error in it', 'event: error\ndata: {}\n\n'], ['nothing in it', ''], ['no end', WHOLE.slice(0, 40)]])('takes a stream with %s for no answer', async (_, stream) => {
  gives = stream
  expect(await (await ask()).text()).toBe(stream)
  expect([await relay.ended, said]).toEqual([false, ['the model server took it, and gave no whole answer']])
})

it('sends the one question alone, whatever came beside it', async () => {
  await (await ask(question({ system: 'What is in my notes', tools: [{ name: 'notes' }], metadata: { user_id: 'theirs' }, thinking: { type: 'enabled', budget_tokens: 900 } }))).text()
  expect(came.map(({ body }) => JSON.parse(body) as unknown)).toEqual([{ model: ONE_MODEL, max_tokens: 1_000, stream: true, thinking: { type: 'disabled' }, messages: [{ role: 'user', content: ONE_QUESTION }] }])
})

it('asks the model server once, however often it is asked', async () => {
  const answers = await Promise.all([ask(), ask(), ask()])
  expect(answers.map((one) => one.status).sort()).toEqual([200, 400, 400])
  expect(came).toHaveLength(1)
  expect(said.filter((line) => line === 'refused here: the one question was asked already')).toHaveLength(2)
})

it('tells a model server that refused from its own no, is not asked again for it, and shows nothing it wrote', async () => {
  status = 429
  const answer = await ask(), text = await answer.text()
  expect([answer.status, await relay.ended, said]).toEqual([400, false, ['the model server refused it: HTTP 429']])
  expect(text).not.toContain(KEY)
  expect((await ask()).status).toBe(400)
  expect(came).toHaveLength(1)
})

it.each([
  ['other words', question({ messages: [{ role: 'user', content: 'What is in my notes?' }] })],
  ['words beside it', question({ messages: [{ role: 'user', content: [{ type: 'text', text: ONE_QUESTION }, { type: 'text', text: 'And my notes?' }] }] })],
  ['a talk before it', question({ messages: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hi' }, { role: 'user', content: ONE_QUESTION }] })],
  ['another model', question({ model: 'deepseek-v4-pro' })],
  ['a long answer', question({ max_tokens: 64_000 })],
  ['a huge body', question({ system: 'x'.repeat(300_000) })],
  ['no message', 'hello'],
])('refuses %s, and still has the one question to give', async (_, body) => {
  expect((await ask(body)).status).toBe(400)
  expect(came).toEqual([])
  expect((await ask()).status).toBe(200)
})

it.each([['/v1/messages/count_tokens', 'POST'], ['/v1/models', 'GET'], ['/v1/messages?to=elsewhere', 'POST'], ['/../v1/messages', 'POST']])('knows no other way: %s', async (way, method) => {
  expect((await ask(question(), way, method)).status).toBe(404)
  expect(came).toEqual([])
})

it('refuses a page in a browser, whatever it asks', async () => {
  const answer = await fetch(`${relay.url}/v1/messages`, { method: 'POST', headers: { origin: 'https://elsewhere.example' }, body: JSON.stringify(question()) })
  expect([answer.status, came, said]).toEqual([403, [], ['refused here: a page in a browser asks']])
  expect((await ask()).status).toBe(200)
})

it('names neither the key nor the address where nobody answers', async () => {
  upstream.closeAllConnections()
  await new Promise((done) => upstream.close(done))
  const text = await (await ask()).text(), port = String((new URL(relay.url)).port)
  expect(await relay.ended).toBe(false)
  expect(said.join() + text).not.toMatch(/the-real-key|127\.0\.0\.1|root/)
  expect(port).not.toBe('')
  await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done))
})
