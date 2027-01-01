/** What they say beside a question is left out of it only where it is surely of something else. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { touchesIt } from './touchesIt.js'

describe('whether it bears on what is asked', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: string[], yes: number, status: number
  beforeEach(() => {
    [sent, yes, status] = [[], 0.9, 200]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      sent.push(JSON.parse(body).messages[1].content)
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: 'yes', logprob: Math.log(yes) }, { token: 'no', logprob: Math.log(1 - yes) }] }] } }] }), { status })
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = () => touchesIt({ question: 'Throw the 6 old chairs away?', options: ['Throw them away', 'Keep them'], heard: 'Rosa sits on the green one.', said: 'Good to know.' }, model, new AbortController().signal)

  it('is asked with the question, its ways, their words and what Chief said', async () => {
    expect(await ask()).toBe(true)
    expect(sent).toEqual(['The question: "Throw the 6 old chairs away?"\nThe ways: "Throw them away", "Keep them"\nThey said: "Rosa sits on the green one."\nThe assistant said to that: "Good to know."'])
  })
  it.each([[0.5, true], [0.2, true], [0.05, false]])('with %s for yes: %s', async (is, touches) => { yes = is; expect(await ask()).toBe(touches) })
  it.each(['maybe', 'yes, it does', ''])('a model of their own that says neither word leaves nothing out: "%s"', async (text) => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ content: [{ type: 'text', text }] }), { status: 200 }))
    expect(await touchesIt({ question: 'Throw the 6 old chairs away?', options: ['Throw them away', 'Keep them'], heard: 'Rosa sits on the green one.', said: '' }, { ...model, isTheirs: true } as never, new AbortController().signal)).toBe(true)
  })
  it('and where nobody could say, it does', async () => { status = 500; expect(await ask()).toBe(true) })
})
