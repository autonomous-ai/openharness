/** Which part of an order another thing takes the place of. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isInIt, otherPart, partsOf, inPlaceOf } from './otherPart.js'

it.each([
  ['Put the compass in the drawer.', ['the compass', 'the drawer']], ['Plant ten lilies by the fence.', ['ten lilies', 'the fence']], ['Print the mat tomorrow.', ['the mat']], ['Turn off the lamp.', ['the lamp']],
  ['Tag the rehearsal notes as final.', ['the rehearsal notes', 'final']], ['Đặt cái la bàn vào ngăn kéo.', ['cái la bàn', 'ngăn kéo']], ['Send Bob the report.', ['the report']], ['Please print the mat.', ['the mat']], ['Water the roses every morning.', ['the roses', 'morning']], ['Gửi Lan cái bản đồ.', ['cái bản đồ']], ['Stop.', []], ['Print the mat. Then close the door.', []],
])('the parts of "%s"', (order, parts) => { expect(partsOf(order)).toEqual(parts) })
it.each([
  ['Put the compass in the drawer.', 'the compass', 'the telescope', 'Put the telescope in the drawer, not the compass.'], ['Put the compass in the drawer.', 'the drawer', 'the box', 'Put the compass in the box, not the drawer.'],
  ['Print the mat on the mat.', 'the mat', 'the map', undefined], ['Send Bob the report.', 'the report', 'the invoice', 'Send Bob the invoice, not the report.'], ['Put the compass in the drawer.', 'the compass', 'telescope', 'Put the telescope in the drawer, not the compass.'],
  // Nobody can tell where that one ends, or it would say two things.
  ['Paint the fence green.', 'the fence green', 'the gate', undefined], ["Don't delete the photos.", 'the photos', 'the videos', undefined], ['Plant ten lilies.', 'ten lilies', 'the tulips', undefined],
])('"%s", and %s is %s', (order, part, thing, is) => { expect(inPlaceOf(order, part, thing, 'en')).toBe(is) })
it('what it has already is no other thing', () => { expect([isInIt('Put the compass away.', 'the compass'), isInIt('Put the compass away.', 'the telescope')]).toEqual([true, false]) })

describe('the small question', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: string[], chances: Record<string, number>, status: number
  beforeEach(() => {
    [sent, chances, status] = [[], { 1: 0.95, 2: 0.03, 0: 0.02 }, 200]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      sent.push(JSON.parse(body).messages[1].content)
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: Object.entries(chances).map(([token, chance]) => ({ token, logprob: Math.log(chance) })) }] } }] }), { status })
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = () => otherPart({ order: 'Put the compass in the drawer.', heard: 'No. The telescope.', parts: ['the compass', 'the drawer'] }, model, new AbortController().signal)
  it('has the order, their words and the parts', async () => {
    expect(await ask()).toBe('the compass')
    expect(sent).toEqual(['The order: "Put the compass in the drawer."\nThen they said: "No. The telescope."\n1: the compass\n2: the drawer'])
  })
  it.each([[{ 1: 0.5, 2: 0.48, 0: 0.02 }, undefined], [{ 0: 0.97, 1: 0.03 }, null], [{ 2: 0.9, 1: 0.1 }, 'the drawer']])('with %o it is %s', async (is, part) => { chances = is as never; expect(await ask()).toBe(part) })
  it('and where nobody could say, none', async () => { status = 500; expect(await ask()).toBeUndefined() })
})
