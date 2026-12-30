import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { prompt } from '../brain/prompts.js'
import { proposes } from './proposes.js'
import type { LookAccess } from '../brain/reason.js'

const ASKED = { question: 'Paint the fence blue or white?', options: ['Blue', 'White'] }
const SAID = 'The fence is sanded and dry. I would paint it white, as the gate is white already. Blue is here too, if you like that more. Shall I begin?'

let server: Server, access: LookAccess, words: Array<Record<string, number> | number>, thoughts: Array<string | number>, asked: Array<{ path: string; system: string; text: string }>
beforeEach(async () => {
  words = []; thoughts = []; asked = []
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      const { system, messages } = JSON.parse(body) as { system?: string; messages: Array<{ role: string; content: string }> }, isWord = request.url!.endsWith('/chat/completions')
      asked.push({ path: request.url!, system: system ?? messages[0]!.content, text: messages.at(-1)!.content })
      const next = (isWord ? words : thoughts).shift() ?? 500
      if (typeof next === 'number') return response.writeHead(next).end('{}')
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(typeof next === 'string' ? { content: [{ type: 'text', text: next }] }
        : { choices: [{ logprobs: { content: [{ top_logprobs: Object.entries(next).map(([token, chance]) => ({ token, logprob: Math.log(chance) })) }] } }] }))
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  access = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k' }
})
afterEach(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) })
const read = (said = SAID, more: Partial<typeof ASKED> = {}) => proposes({ ...ASKED, ...more, said }, access, new AbortController().signal)

it('is one word of the model, from the end of what the agent wrote, the question and the options', async () => {
  words = [{ B: 0.9, A: 0.08, 0: 0.02 }]
  expect(await read(`${'Long ago. '.repeat(400)}${SAID}`)).toBe(1)
  expect(asked).toHaveLength(1)
  const [{ path, system, text }] = asked
  expect([path, system]).toEqual(['/v1/chat/completions', prompt('think-proposes')])
  expect(text).toContain('| The fence is sanded and dry.'.slice(2))
  expect(text).toMatch(/The question: Paint the fence blue or white\?\nOptions:\nA\. Blue\nB\. White$/)
  expect(text.length).toBeLessThan(2_900)
})
it('none of them is -1', async () => {
  words = [{ 0: 0.8, A: 0.1, B: 0.1 }]
  expect(await read('Blue or white? Both are here.')).toBe(-1)
})
it('where it is not sure, one thought says it', async () => {
  for (const [said, is] of [['B', 1], ['It would begin with white.\n\nAnswer: B', 1], ['0', -1], ['Answer: 0', -1]] as const) {
    words = [{ A: 0.5, B: 0.45, 0: 0.05 }]; thoughts = [said]; asked = []
    expect(await read(), said).toBe(is)
    expect(asked.map(({ path }) => path)).toEqual(['/v1/chat/completions', '/v1/messages'])
  }
})
it('and with neither nobody knows: it is left out', async () => {
  words = [{ A: 0.5, B: 0.45 }]; thoughts = ['It may be either.', 500]
  expect(await read()).toBeUndefined()
  words = [500]; thoughts = [500]
  expect(await read()).toBeUndefined()
  asked = []
  expect(await read('  ')).toBeUndefined()
  expect(asked).toEqual([])
})
it('stops when it is told to', async () => {
  const stop = new AbortController(); stop.abort()
  expect(await proposes({ ...ASKED, said: SAID }, access, stop.signal)).toBeUndefined()
})
