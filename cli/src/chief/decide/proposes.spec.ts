import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prompt } from '../brain/prompts.js'
import { proposes } from './proposes.js'
import { holdLooks, type LookAccess } from '../brain/reason.js'

const ASKED = { question: 'Paint the fence blue or white?', options: ['Blue', 'White'] }
const SAID = 'The fence is sanded and dry. I would paint it white, as the gate is white already. Blue is here too, if you like that more. Shall I begin?'

/** [thoughts]: of the options as they stand, and the other way round. */
let server: Server, access: LookAccess, words: Array<Record<string, number> | number>, thoughts: Array<string | number>, asked: Array<{ path: string; system: string; text: string }>
beforeEach(async () => {
  words = []; thoughts = []; asked = []
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      const { system, messages } = JSON.parse(body) as { system?: string; messages: Array<{ role: string; content: string }> }, isWord = request.url!.endsWith('/chat/completions')
      asked.push({ path: request.url!, system: system ?? messages[0]!.content, text: messages.at(-1)!.content })
      const next = (isWord ? words.shift() : thoughts[/\nA\. Blue/.test(asked.at(-1)!.text) ? 0 : 1]) ?? 500
      if (typeof next === 'number') return response.writeHead(next).end('{}')
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(typeof next === 'string' ? { content: [{ type: 'text', text: next }] }
        : { choices: [{ logprobs: { content: [{ top_logprobs: Object.entries(next).map(([token, chance]) => ({ token, logprob: Math.log(chance) })) }] } }] }))
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  access = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k' }
})
afterEach(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) })
const read = (said = SAID, more: Partial<Parameters<typeof proposes>[0]> = {}) => proposes({ ...ASKED, ...more, said }, access, new AbortController().signal)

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
describe('where it is not sure, two thoughts say it, one with the options the other way round', () => {
  const unsure = { A: 0.5, B: 0.45, 0: 0.05 }
  it.each<[string, Array<string | number>, number | undefined, number]>([
    ['both the same, against the word', ['B', 'A'], undefined, 1],
    ['with what they thought before it', ['It would begin with white.\n\nAnswer: B', 'White, so: A'], undefined, 1],
    ['that it is none of them', ['0', 'Answer: 0'], undefined, -1],
    ['one of them alone, where the other gave no answer', ['0', 500], -1, -1],
    ['they differ: the one that the word says as well', ['B', 'B'], undefined, 0],
    ['they differ: with what its writer took it for', ['B', 'B'], 1, 0],
    ['and the most of all four', ['B', '0'], 1, 1],
  ])('%s', async (_, said, mark, is) => {
    words = [unsure]; thoughts = said
    expect(await read(SAID, { mark })).toBe(is)
    expect(asked.map(({ path }) => path)).toEqual(['/v1/chat/completions', '/v1/messages', '/v1/messages'])
    expect(asked.slice(1).map(({ text }) => /A\. (.*)\nB\. (.*)$/.exec(text)!.slice(1)).sort()).toEqual([['Blue', 'White'], ['White', 'Blue']])
  })
})
// A question that opens while they talk had the look's pick: what each better one waits for was held until the talk was over (2027-01-01).
it('is thought about while they talk too, and only for the old sessions once that is over', async () => {
  const release = holdLooks(true)
  try {
    words = [{ A: 0.5, B: 0.45, 0: 0.05 }, { A: 0.5, B: 0.45, 0: 0.05 }]; thoughts = ['B', 'A']
    expect(await Promise.race([read(), new Promise((done) => setTimeout(done, 2_000, 'held'))])).toBe(1)
    let is: number | undefined
    const old = proposes({ ...ASKED, said: SAID }, access, new AbortController().signal, { last: true }).then((one) => { is = one })
    await new Promise((done) => setTimeout(done, 200))
    // Its one word is in no line, and the two thoughts are.
    expect([is, asked.length]).toEqual([undefined, 4])
    release()
    await old
    expect([is, asked.length]).toEqual([1, 6])
  } finally { release() }
})
it('is thought about as well where its writer took another for it, and not where it took the same', async () => {
  words = [{ B: 0.9, A: 0.1 }, { B: 0.9, A: 0.1 }]; thoughts = ['A', 'B']
  expect(await read(SAID, { mark: 1 })).toBe(1)
  expect(asked).toHaveLength(1)
  expect(await read(SAID, { mark: 0 })).toBe(0)
  expect(asked).toHaveLength(4)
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
