/** Whether what came of an order may be said where others hear it: one word of the model for each of the words, and anything but a clear one is no. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mayBeAloud } from './aloud.js'

describe('whether others may hear it', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: string[], odds: (text: string) => number
  beforeEach(() => {
    [sent, odds] = [[], () => -5]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      const text = JSON.parse(body).messages[1].content as string, sure = 1 / (1 + Math.exp(-odds(text)))
      sent.push(text)
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: 'private', logprob: Math.log(sure) }, { token: 'work', logprob: Math.log(1 - sure) }] }] } }] }))
    })
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
  const ask = () => mayBeAloud(['I painted the fence.', 'the fence is painted'], model, new AbortController().signal)

  it('asks of the agent’s own words and of Chief’s', async () => {
    expect(await ask()).toBe(true)
    expect(sent.sort()).toEqual(['The agent wrote: "I painted the fence."', 'The agent wrote: "the fence is painted"'])
  })
  it.each(['I painted the fence.', 'the fence is painted'])('not where "%s" alone is not clearly of work', async (words) => {
    odds = (text) => (text.includes(words) ? -0.8 : -5)
    expect(await ask()).toBe(false)
  })
  it.each(['late', 'given up'])('nor where the word is there, and it is %s', async (how) => {
    const stop = new AbortController(), now = Date.now()
    odds = () => { if (how === 'late') vi.spyOn(Date, 'now').mockReturnValue(now + 5_001); else stop.abort(); return -5 }
    expect(await mayBeAloud(['I painted the fence.'], model, stop.signal)).toBe(false)
  })
  it('nor where nobody could say', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('no way there') })
    expect(await ask()).toBe(false)
  })
})
