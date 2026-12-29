/** Several agents of one name, as somebody new has them: "tell web to stop", with a web in the shop, one in the bakery and one in the garden, got "Say it
 *  once more?" and nobody was told which of them was asked for. Made-up words only. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, web: ChiefAgent[], voices: number, asked: string[]
beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, voices, asked] = [new FakeReader(), new FakeDevices(), 0, []]
  web = ['shop', 'bakery', 'garden'].map((one) => reader.add('web', { id: `web-${one}`, folder: `/w/${one}` }))
  for (const name of ['Docs', '1', '2']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const session: Session = { ask: async (text) => { asked.push(text); return { text: '<say></say>', tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {} })
  talk.line({ touch: 'talk' })
  await say('how is Docs')
  asked = []
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const sends = (): string[] => devices.sends.map(({ agentId, text }) => `${agentId}: ${text.split('\n')[0]}`)

it('an order for one of several is asked back with their names, and goes to the one they say then, by code', async () => {
  expect(await say('tell web to stop until tomorrow')).toBe('Which one, web in shop, web in bakery or web in garden?')
  expect(sends()).toEqual([])
  expect(await say('the bakery one')).toMatch(/^(?:Sent to|Done, it is with) web in bakery/)
  expect(sends()).toEqual(['web-bakery: Stop until tomorrow.'])
  expect(devices.sends[0]!.text).toContain('What I said aloud to Chief: "tell web to stop until tomorrow … the bakery one"')
  expect(asked).toEqual([])
})
it.each([
  ['bakery', 'bakery'], ['in the bakery', 'bakery'], ['the one in the garden', 'garden'], ['web in the shop', 'shop'], ['the second one', 'bakery'], ['the first', 'shop'], ['the last one', 'garden'], ['uh, the garden one please', 'garden'], ['tell the garden one', 'garden'],
])('"%s" says which', async (words, one) => {
  await say('tell web to stop')
  await say(words)
  expect(sends()).toEqual([`web-${one}: Stop.`])
})
it('all of them is each', async () => {
  await say('tell web to stop')
  await say('all of them')
  expect(sends().sort()).toEqual(['web-bakery: Stop.', 'web-garden: Stop.', 'web-shop: Stop.'])
})
it.each(['no', 'none', 'never mind', 'forget it', 'no, wait'])('"%s" is none', async (words) => {
  await say('tell web to stop')
  await say(words)
  expect(sends()).toEqual([])
})
it.each(['the kitchen one', 'yes', 'the bakery needs more flour', 'how is the garden one doing'])('and "%s" does not say it: nothing is sent by code', async (words) => {
  await say('tell web to stop')
  await say(words)
  expect(sends()).toEqual([])
})
it('another order goes its own way, and the one before is over', async () => {
  await say('tell web to stop')
  await say('tell Docs to wait')
  expect(sends()).toEqual(['docs-0000-4000: Wait.'])
  await say('the bakery one')
  expect(sends()).toHaveLength(1)
})
it.each([['tell web in the bakery to stop', 'web-bakery: Stop.'], ['tell the bakery web to stop', 'web-bakery: Stop.'], ['tell agent 2 to use euros', '2-0000-4000: Use euros.'], ['tell the agent 1 to stop', '1-0000-4000: Stop.'], ['ask agent docs to wait', 'docs-0000-4000: Wait.']])('"%s" is asked nothing', async (words, went) => {
  expect(await say(words)).toMatch(/Sent|Done|have it/)
  expect(sends()).toEqual([went])
})
it('in Vietnamese as well', async () => {
  expect(await say('bảo web dừng tới mai')).toBe('Web in shop, web in bakery hay web in garden?')
  await say('cái bakery')
  expect(sends()).toEqual(['web-bakery: Dừng tới mai.'])
})

it.each([['main', 'tell Docs to delete the main branch'], ['production', 'tell Docs to wipe the production database'], ['main', 'tell main to delete the main branch']])('with an agent called %s, "%s" is said back first', async (name, words) => {
  reader.add(name)
  expect(await say(words)).toMatch(/\?$/)
  expect(sends()).toEqual([])
})

it('an agent that is called as the thing they are asked about takes no answer to it', async () => {
  for (const name of ['beta', 'launch']) reader.add(name)
  const d = decisions.add({ kind: 'other', agent: web[0]!.id, message: reader.write(web[0]!, 'agent', 'Open the beta tonight?').n, question: 'Open the beta tonight?', options: ['Yes, open it', 'No, keep it closed'], facts: [], spoken: 'The beta launch is ready. Open it tonight?', pick: 0, why: 'It is ready.', topic: 'Beta launch', yes: 0, no: 1 })
  talk.line({ touch: 'next', decision: d.id })
  await devices.until(() => devices.clips.some((clip) => clip.text.includes('Open it tonight?')))
  await say('hold the beta launch until Friday')
  expect(sends()).toEqual(['web-shop: hold the beta launch until Friday'])
  await say('tell beta to stop')
  expect(sends().at(-1)).toBe('beta-0000-4000: Stop.')
})
