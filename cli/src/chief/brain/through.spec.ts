/** Whether they are through as they pause: what the model is asked, by which way, and what is made of its word. Made-up words only. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Paused, Chances } from './pause.js'
import { through } from './through.js'

let sent: Array<{ url: string; body: { model: string; messages: Array<{ content: string }>; max_tokens: number } }>, says: Array<{ token: string; logprob: number }>
beforeEach(() => {
  sent = []
  says = [{ token: 'through', logprob: Math.log(0.9) }, { token: 'on', logprob: Math.log(0.1) }]
  vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => { sent.push({ url, body: JSON.parse(body) }); return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: says }] } }] })) })
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
const access = { baseUrl: 'http://127.0.0.1:1/words', model: 'm', key: async () => 'k' }
const ask = (said: string, before?: Paused['talk']['before'], isTheirs?: true) => through({ said, silentMs: 500, talk: { past: [], ...(before && { before }) } }, { ...access, ...(isTheirs && { isTheirs }) }, new AbortController().signal)

it('is told what Chief said last and what they have said until now, and answers with one word', async () => {
  expect((await ask('Tell Site that the', { text: '[calm] Site is live. Anything else?', ago: 4_000 })).through).toBeCloseTo(0.9)
  expect(sent[0]).toMatchObject({ url: 'http://127.0.0.1:1/words/v1/chat/completions', body: { model: 'm', max_tokens: 1 } })
  expect(sent[0]!.body.messages[1]!.content).toBe('Chief said last: "Site is live. Anything else?"\n\nThe person, since they began: "Tell Site that the"\n\nThey have been silent for half a second.')
  await ask('How is Site?')
  expect(sent[1]!.body.messages[1]!.content).toBe('Chief has said nothing yet.\n\nThe person, since they began: "How is Site?"\n\nThey have been silent for half a second.')
})
// This model is one of others (outward.ts).
it('is told no key', async () => {
  const key = `sk-ant-api03-${'Zq7'.repeat(20)}`
  await ask(`Tell Site the key is ${key} and`, { text: `It asked for ${key}.`, ago: 1_000 })
  expect(sent[0]!.body.messages[1]!.content).not.toContain('Zq7Zq7')
  expect(sent[0]!.body.messages[1]!.content).toMatch(/Tell Site the key is .+ and"\n/)
})
it('counts only the three words it was asked for, and gives back how likely two of them are', async () => {
  says = [{ token: ' On', logprob: Math.log(0.4) }, { token: 'through', logprob: Math.log(0.1) }, { token: 'tell', logprob: Math.log(0.3) }, { token: 'The', logprob: Math.log(0.2) }]
  const { through: is, telling }: Chances = await ask('The menu is too long.')
  expect([is, telling].map((one) => Math.round(one * 1_000) / 1_000)).toEqual([0.125, 0.375])
})
it('has no idea where the model tells nothing, and where it takes longer than anybody waits', async () => {
  says = []
  await expect(ask('How is Site?')).rejects.toThrow('unreadable')
  vi.stubGlobal('fetch', (_: string, { signal }: { signal: AbortSignal }) => new Promise((_done, failed) => { signal.addEventListener('abort', () => failed(signal.reason)) }))
  const since = Date.now()
  await expect(ask('How is Site?')).rejects.toThrow('timeout')
  expect(Date.now() - since).toBeLessThan(4_000)
})

it('is told what still waits for their answer, where Chief has gone on to something else since', async () => {
  await through({ said: 'The other one.', silentMs: 500, talk: { past: [], before: { text: 'It stays cool there.', ago: 4_000 }, open: { question: 'Where does the bench go?', options: ['Under the tree', 'At the gate'] } } }, access, new AbortController().signal)
  expect(sent[0]!.body.messages[1]!.content).toBe('Chief said last: "It stays cool there."\n\nStill open, and theirs to answer: "Where does the bench go?" One of: Under the tree; At the gate.\n\nThe person, since they began: "The other one."\n\nThey have been silent for half a second.')
})
it('is told how long they have been silent', async () => {
  for (const silentMs of [1_500, 12_000]) await through({ said: 'Paint the', silentMs, talk: { past: [] } }, access, new AbortController().signal)
  expect(sent.map(({ body }) => body.messages[1]!.content.split('\n').at(-1))).toEqual(['They have been silent for 1.5 seconds.', 'They have been silent for 12 seconds.'])
})
// A friend answers such a remark at once, and waits for what comes behind "I talked to my sister about the summer." (2027-01-01).
it('asks only when it is asked whether what they tell is small talk, and keeps no key in that either', async () => {
  const { small } = await ask('It is raining again outside.', { text: '[calm] Site is live.', ago: 4_000 })
  expect(sent.length).toBe(1)
  says.push({ token: 'answer', logprob: Math.log(0.6) }, { token: 'wait', logprob: Math.log(0.2) })
  expect(await small!()).toBeCloseTo(0.75)
  expect(sent[1]!.body.messages[1]!.content).toBe('Chief said last: "Site is live."\n\nThe person: "It is raining again outside."')
  await (await ask(`I lost sk-ant-api03-${'Zq7'.repeat(20)}`)).small!()
  expect(sent.at(-1)!.body.messages[1]!.content).not.toContain('Zq7Zq7')
})
it('and never on a model of theirs, which says one word and not how sure it is of it', async () => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'telling' }] })))
  expect(await ask('It is raining again outside.', undefined, true)).toEqual({ through: 0, telling: 1 })
})
