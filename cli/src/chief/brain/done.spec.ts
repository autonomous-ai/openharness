/** Whether what they had asked for is done, by the agent's last words: one word of the model, and anything but a clear one is no. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isDone, type Ending } from './done.js'

describe('whether what they asked for is done', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: Array<{ messages: Array<{ content: string }>; max_tokens: number }>, status: number, word: [string, number]
  beforeEach(() => {
    [sent, status, word] = [[], 200, ['done', 0.99]]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      const [is, sure] = word, other = { open: 'done', done: 'open' }[is] ?? 'the'
      sent.push(JSON.parse(body))
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: is, logprob: Math.log(sure) }, { token: other, logprob: Math.log(1 - sure) }] }] } }] }), { status })
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = (more: Partial<Ending> = {}) => isDone({ asked: 'paint the fence', said: 'The fence is blue.', ...more }, model, new AbortController().signal)

  it('gives the model what they asked and the last that was written, and asks for one word', async () => {
    expect(await ask()).toBe(true)
    expect(sent.map(({ max_tokens, messages }) => [max_tokens, messages[1]!.content])).toEqual([[1, 'They asked: "paint the fence"\n\nThe agent wrote last:\n"The fence is blue."']])
  })
  it('of a long message the end, where it says how it went', async () => {
    await ask({ said: `${'a plank. '.repeat(2_000)}The key is missing.` })
    expect(sent[0]!.messages[1]!.content.length).toBeLessThan(3_100)
    expect(sent[0]!.messages[1]!.content).toContain('The key is missing.')
  })
  it.each([['open', 0.99], ['done', 0.7], ['well', 0.99]] as Array<[string, number]>)('is not told of "%s" at %s', async (...is) => {
    word = is
    expect(await ask()).toBe(false)
  })
  it('nor where nobody could say', async () => {
    status = 500
    expect(await ask()).toBe(false)
    vi.stubGlobal('fetch', async () => { throw new TypeError('no way there') })
    expect(await ask()).toBe(false)
  })
})
