/** Whether a message is what they want an agent to get now: what the model is given for it, and what comes of its word. Made-up words only. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fitOf, type Written } from './fits.js'

const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
let given: string[], odds: Record<string, number>, alone: Record<string, number> | undefined, status: number
beforeEach(() => {
  [given, odds, alone, status] = [[], { so: 0.9, more: 0.1 }, undefined, 200]
  vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
    given.push(JSON.parse(body).messages[1].content)
    return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: Object.entries(alone && given.at(-1)!.startsWith('They say now') ? alone : odds).map(([token, is]) => ({ token, logprob: Math.log(is) })) }] } }] }), { status })
  })
})
afterEach(() => { vi.unstubAllGlobals() })
const ask = (past: Written['past'] = []) => fitOf({ past, said: 'The second one.', to: 'Painter', message: 'Wait until Friday.' }, model, new AbortController().signal)

it('gives the model the last eight lines of the talk with what went then, what they say now, and the message with whom it is for', async () => {
  await ask([{ heard: 'How is it?', said: 'Dry.' }, { heard: 'And the gate?', said: '[calm] Red.' }, { heard: 'Tell Docs to stop.', said: 'Sent to Docs!', went: [{ to: 'Docs', message: 'Stop.' }] }, { heard: '', said: 'The painter asks when.' }, { heard: 'Tell the painter to wait until Friday.', said: 'Which one?' }])
  expect(given).toEqual([['They said: "And the gate?"', 'Chief said: "Red."', 'They said: "Tell Docs to stop."', 'Went to Docs: "Stop."', 'Chief said: "Sent to Docs!"', 'Chief said: "The painter asks when."', 'They said: "Tell the painter to wait until Friday."', 'Chief said: "Which one?"', 'They say now: "The second one."', 'Message to Painter: "Wait until Friday."'].join('\n')])
})
it('fits from 0.4 on, whatever else is likelier; under that it is the likeliest of the others', async () => {
  expect(await ask()).toBe('so')
  odds = { so: 0.41, before: 0.59 }
  expect(await ask()).toBe('so')
  odds = { so: 0.39, before: 0.41, more: 0.2 }
  expect(await ask()).toBe('before')
})
it('and nobody could say where the model fails or says another word', async () => {
  odds = { hello: 1 }
  expect(await ask()).toBeUndefined()
  status = 500
  expect(await ask()).toBeUndefined()
})
// "Stop Site." and then "Tell it to go on.": read behind the old order the new one was near even, and 7 of 9 were asked back (2027-01-01).
it('what turns round an order that went to that agent is asked about by itself: the later word counts', async () => {
  const stopped = [{ heard: 'Tell the painter to start.', said: 'Told Painter: start.', went: [{ to: 'Painter', message: 'Start.' }] }]
  odds = { so: 0.3, against: 0.7 }; alone = { so: 0.9, against: 0.1 }
  expect(await ask(stopped)).toBe('so')
  expect(given.at(-1)).toBe('They say now: "The second one."\nMessage to Painter: "Wait until Friday."')
  // Nor is it, by itself, what they said: it stays held back.
  alone = { so: 0.5, against: 0.5 }
  expect(await ask(stopped)).toBe('against')
})
it('and only that: what went to another, or an order from before, is asked about once', async () => {
  odds = { so: 0.3, against: 0.7 }; alone = { so: 1 }
  expect(await ask([{ heard: 'Tell Docs to stop.', said: 'Told Docs: stop.', went: [{ to: 'Docs', message: 'Stop.' }] }])).toBe('against')
  odds = { so: 0.1, before: 0.9 }
  expect(await ask([{ heard: 'Tell the painter to start.', said: 'Told Painter: start.', went: [{ to: 'Painter', message: 'Start.' }] }])).toBe('before')
  expect(given).toHaveLength(2)
})
