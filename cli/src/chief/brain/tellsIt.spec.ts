/** An order to ask is dropped only where what Chief knows is surely the answer to it. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tellsIt } from './tellsIt.js'

describe('whether it is what they wanted to know', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: string[], yes: number, status: number
  beforeEach(() => {
    [sent, yes, status] = [[], 0.99, 200]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      sent.push(JSON.parse(body).messages[1].content)
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: 'yes', logprob: Math.log(yes) }, { token: 'no', logprob: Math.log(1 - yes) }] }] } }] }), { status })
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = () => tellsIt({ heard: 'Ask Rosa how many chairs there are.', said: 'Rosa says there are six.' }, model, new AbortController().signal)

  it('is asked with their words and what Chief would say', async () => {
    expect(await ask()).toBe(true)
    expect(sent).toEqual(['They want this asked: "Ask Rosa how many chairs there are."\nThe assistant would say: "Rosa says there are six."'])
  })
  it.each([[0.9, true], [0.6, false], [0.1, false]])('with %s for yes: %s', async (is, tells) => { yes = is; expect(await ask()).toBe(tells) })
  it('and where nobody could say, it is not', async () => { status = 500; expect(await ask()).toBe(false) })
})
