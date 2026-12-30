/** Whose words an open line of LIVE has heard: what the model is asked, and what comes of its answer. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LINE_WHOM_CASES } from '../testing/lineWhomCases.js'
import { isForAgent, whose } from './whose.js'

const access = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, signal = new AbortController().signal
let sent: Array<{ messages: Array<{ content: string }> }>, chances: Record<string, number>
beforeEach(() => {
  sent = []
  vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
    sent.push(JSON.parse(body))
    return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: Object.entries(chances).map(([token, is]) => ({ token, logprob: Math.log(is) })) }] } }] }))
  })
})
afterEach(() => { vi.unstubAllGlobals() })

it('is asked with what they said to that agent before, what it said last, and what was heard now, and answered with the odds', async () => {
  chances = { agent: 0.9, room: 0.1 }
  expect(await whose({ heard: 'And the gate.', last: 'The fence is blue.', before: ['How is it?', 'Paint the fence.'] }, access, signal)).toBeCloseTo(Math.log(9), 5)
  expect(sent[0]!.messages[0]!.content).toMatch(/Write one word: agent or room\.$/)
  expect(sent[0]!.messages[1]!.content).toBe('The person said to the agent before: "How is it?" "Paint the fence."\nThe agent said last: "The fence is blue."\n\nHeard now: "And the gate."')
  chances = { room: 0.95, agent: 0.05 }
  expect(await whose({ heard: 'Lunch?', before: [] }, access, signal)).toBeCloseTo(Math.log(0.05 / 0.95), 5)
  expect(sent[1]!.messages[1]!.content).toBe('The person has said nothing to the agent before.\nThe agent has said nothing yet.\n\nHeard now: "Lunch?"')
})
it('hands on no key that was said or shown there', async () => {
  chances = { agent: 1 }
  await whose({ heard: `the key is shop_${'a1b2c3d4'.repeat(4)}`, before: [] }, access, signal)
  expect(JSON.stringify(sent)).not.toContain('a1b2c3d4a1b2c3d4')
})
describe('they go', () => {
  it.each([['Paint the gate.', 4, 1.2, true], ['Paint the gate.', undefined, 0, true], ['The small one.', -1.5, 0, true], ['Coming for lunch?', -4, 1.2, false], ['The small one.', -1.5, -3, false], ['Yes.', 4, 1.2, true], ['Yes.', undefined, 0, true], ['Yes.', 6, -0.5, true], ['Yes.', 6, -1.5, false], ['Không.', 6, -2, false]])('"%s" at %s and a voice of %s: %s', (words, odds, near, is) => {
    expect(isForAgent(words, odds, near)).toBe(is)
  })
})
it('its cases for the real model have both, in both languages, and none twice', () => {
  const [theirs, room] = (['theirs', 'room'] as const).map((of) => LINE_WHOM_CASES.flatMap((one) => one[of]))
  expect([theirs!.length, room!.length].every((n) => n >= 40)).toBe(true)
  for (const all of [theirs!, room!]) { expect(new Set(all).size).toBe(all.length); expect(all.filter((one) => /[ăâđêôơưạảấầẩậắằặẹẻẽếềểệỉịọỏốồổộớờởợụủứừửựỳỷỹ]/iu.test(one)).length).toBeGreaterThan(8) }
})
