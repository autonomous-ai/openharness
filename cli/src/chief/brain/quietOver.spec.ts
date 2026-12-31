/** Whether the quiet they asked for is over with what they say: one word of the model, and anything but a clear one is no. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isQuietOver, type OnQuiet } from './quietOver.js'

describe('whether the quiet is over', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: Array<{ messages: Array<{ content: string }>; max_tokens: number }>, status: number, word: [string, number]
  beforeEach(() => {
    [sent, status, word] = [[], 200, ['over', 0.9]]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      const [is, sure] = word, other = { over: 'still', still: 'over' }[is] ?? 'the'
      sent.push(JSON.parse(body))
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: is, logprob: Math.log(sure) }, { token: other, logprob: Math.log(1 - sure) }] }] } }] }), { status })
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = (more: Partial<OnQuiet> = {}) => isQuietOver({ heard: 'We are done here.', ...more }, model, new AbortController().signal)

  it('gives the model what they say, and how they asked for the quiet where that is known, and asks for one word', async () => {
    expect([await ask({ wish: 'Hush until noon.' }), await ask()]).toEqual([true, true])
    expect(sent.map(({ max_tokens, messages }) => [max_tokens, messages[1]!.content])).toEqual([[1, 'They asked for it: "Hush until noon."\nThey say now: "We are done here."'], [1, 'They say now: "We are done here."']])
  })
  it.each([['still', 0.9], ['over', 0.4], ['well', 0.99]] as Array<[string, number]>)('is not by "%s" at %s', async (...is) => {
    word = is
    expect(await ask()).toBe(false)
  })
  it('nor where nobody could say', async () => {
    status = 500
    expect(await ask()).toBe(false)
  })
})
