/** Whether a message says more than they did: what the model is given for it, and what comes of its word. Made-up words only. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saysMore, type Written } from './adds.js'

const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
let given: string[], more: number, status: number
beforeEach(() => {
  [given, more, status] = [[], 0.01, 200]
  vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
    given.push(JSON.parse(body).messages[1].content)
    return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: 'more', logprob: Math.log(more) }, { token: 'same', logprob: Math.log(1 - more) }] }] } }] }), { status })
  })
})
afterEach(() => { vi.unstubAllGlobals() })
const ask = (past: Written['past'] = []) => saysMore({ past, said: 'The second one.', to: 'Painter', message: 'Wait until Friday.' }, model, new AbortController().signal)

it('gives the model the last six lines of the talk, what they said, and the message with whom it is for', async () => {
  await ask([{ heard: 'How is it?', said: 'Dry.' }, { heard: 'And the gate?', said: '[calm] Red.' }, { heard: '', said: 'The painter asks when.' }, { heard: 'Tell the painter to wait until Friday.', said: 'Which one?' }])
  expect(given).toEqual([['Chief said: "Dry."', 'They said: "And the gate?"', 'Chief said: "Red."', 'Chief said: "The painter asks when."', 'They said: "Tell the painter to wait until Friday."', 'Chief said: "Which one?"', 'They said: "The second one."', 'Message to Painter: "Wait until Friday."'].join('\n')])
})
it('says more from odds of one to e on, and where nobody could say', async () => {
  expect(await ask()).toBe(false)
  more = 0.25
  expect(await ask()).toBe(false)
  more = 0.3
  expect(await ask()).toBe(true)
  status = 500
  more = 0.01
  expect(await ask()).toBe(true)
})
