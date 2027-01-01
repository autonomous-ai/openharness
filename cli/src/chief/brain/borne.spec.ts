/** Whether what Chief is about to state is so by what it was told: the question the model gets, and how its answer is read. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bears } from './borne.js'

describe('whether a sentence is borne out', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: Array<{ url: string; body: { messages: Array<{ content: string }>; max_tokens: number } }>, says: Array<{ token: string; logprob: number }>, status: number
  beforeEach(() => {
    [sent, says, status] = [[], [], 200]
    vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => { sent.push({ url, body: JSON.parse(body) }); return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: says }] } }] }), { status }) })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = (sentences: string[]) => bears({ asked: 'how many boats are in the harbor?', told: ['Harbor: four boats are in, two are out.', ''], sentences }, model, new AbortController().signal)

  it('gives the model what Chief was told, their question and one sentence, and asks for one word', async () => {
    says = [{ token: 'yes', logprob: -0.01 }]
    await ask(['Four boats are in the harbor.'])
    expect(sent).toHaveLength(1)
    expect(sent[0]!.url).toMatch(/\/v1\/chat\/completions$/)
    expect(sent[0]!.body.max_tokens).toBe(1)
    expect(sent[0]!.body.messages[1]!.content).toBe('The notes:\nHarbor: four boats are in, two are out.\n\nThey asked: "how many boats are in the harbor?"\nThe sentence: "Four boats are in the harbor."')
  })
  it('keeps the sentences that are, each by itself, in their order', async () => {
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      const isSo = /The sentence: "(?:Four|Two)/.test(JSON.parse(body).messages[1].content)
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: isSo ? 'yes' : 'no', logprob: -0.01 }] }] } }] }))
    })
    expect(await ask(['Four boats are in the harbor.', 'Site opens it now.', 'Two are out.'])).toEqual(['Four boats are in the harbor.', 'Two are out.'])
  })
  it('keeps none that is only likely', async () => {
    says = [{ token: 'yes', logprob: Math.log(0.7) }, { token: 'no', logprob: Math.log(0.3) }]
    expect(await ask(['Four boats are in the harbor.'])).toEqual([])
  })
  it('tells that nobody could say from that none is so', async () => {
    status = 500
    expect(await ask(['Four boats are in the harbor.'])).toBeUndefined()
    status = 200
    says = [{ token: 'well', logprob: 0 }]
    expect(await ask(['Four boats are in the harbor.'])).toBeUndefined()
    vi.stubGlobal('fetch', async () => { throw new TypeError('no way there') })
    expect(await ask(['Four boats are in the harbor.', 'Two are out.'])).toBeUndefined()
  })
  it('keeps none with nothing it was told', async () => {
    expect(await bears({ asked: 'how many boats are in the harbor?', told: ['', '  '], sentences: ['Four boats are in the harbor.'] }, model, new AbortController().signal)).toEqual([])
    expect(await ask([])).toEqual([])
  })
})
