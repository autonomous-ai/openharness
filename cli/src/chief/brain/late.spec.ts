/** What is asked for one word while they wait: one answer that is long in coming holds up nothing, and throws away nothing that is so. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { unclaimed } from './claims.js'
import { fitOf } from './fits.js'
import { settledOf } from './settled.js'
import { isOpenWhich } from './which.js'

const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, over = new AbortController().signal
let asked: number, word: string
beforeEach(() => {
  asked = 0
  vi.stubGlobal('fetch', async () => ++asked === 1 ? await new Promise(() => {}) : new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: word, logprob: -0.01 }] }] } }] })))
})
afterEach(() => { vi.unstubAllGlobals() })

// "The bigger mail plan would be $49 a month." was thrown away for it, and they heard "I have no answer to that." (2026-12-31).
it.each([
  ['whether an answer claims that something went', 'open', async () => await unclaimed({ said: 'What does it cost?', sentences: ['It would be $49.'] }, model, over), ['It would be $49.']],
  ['whether they want it sent now', 'send', async () => await settledOf({ past: [], said: 'Tell Site to paint it red.', to: 'Site', message: 'Paint it red.' }, model, over), 'send'],
  ['whether it is what they want', 'so', async () => await fitOf({ past: [], said: 'Tell Site to paint it red.', to: 'Site', message: 'Paint it red.' }, model, over), 'so'],
  ['whether they left open whom they mean', 'open', async () => await isOpenWhich({ past: [], said: 'Paint it red.', to: 'Site', others: ['Docs'] }, model, over), true],
] as const)('%s is asked once more', async (_, says, ask, is) => {
  word = says
  const since = Date.now()
  expect([await ask(), asked]).toEqual([is, 2])
  expect(Date.now() - since).toBeLessThan(1_500)
})

// "Why?" was answered with "Pumps says it's the only one still on the old power board.", and that was taken out, as if it had claimed that something went: nobody had said so in time. The model
// was asked anew, and told of what another agent asks (1 of 180 answers, 2026-12-31).
it('an answer is no claim only because nobody could say so in time: that is asked anew before it is thrown away', async () => {
  const so = ["Pumps says it's the only one still on the old power board."], ask = async (most: number): Promise<string[]> => await unclaimed({ said: 'Why?', sentences: so }, model, over, most)
  let silent = 2
  vi.stubGlobal('fetch', async (_: string, { signal }: { signal: AbortSignal }) => ++asked > silent
    ? new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: 'open', logprob: -0.01 }] }] } }] }))
    : await new Promise((_done, stopped) => { signal.addEventListener('abort', () => stopped(signal.reason)) }))
  expect([await ask(800), asked]).toEqual([so, 3])
  // Where nobody can say then either, it is still not told.
  ;[asked, silent] = [0, 9]
  expect([await ask(150), asked]).toEqual([[], 2])
  // A model of the person's own is paid for by them, call by call.
  asked = 0
  expect([await unclaimed({ said: 'Why?', sentences: so }, { ...model, isTheirs: true }, over, 150), asked]).toEqual([[], 1])
})
