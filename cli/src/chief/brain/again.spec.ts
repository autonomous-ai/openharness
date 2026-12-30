/** An order that takes more than one try: what was said a moment before the light was tapped again counts, and what is refused is not tried for ever. Made-up words only. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivered, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk
/** What the model does with their words, and what it writes then. */
let mind: () => Promise<string>
beforeEach(async () => {
  const at = folder(), reader = new FakeReader()
  devices = new FakeDevices()
  for (const name of ['Site planner', 'Site painter']) reader.add(name)
  // Two minutes ago, in a talk that is over.
  new Book(at).write('talk', { t: new Date(Date.now() - 120_000).toISOString(), heard: 'tell the site one to wait until Friday', said: 'Site planner or Site painter?' })
  const book = new Book(at)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  const session = { ask: async () => ({ text: `<say>${await mind()}</say>`, tokens: 1 }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {} })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ touch: 'talk' })
  talk.line({ heard: { id: 'v1', text } })
  await devices.until(() => devices.clips.length > from)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map(({ text }) => text).join(' ')
}
const tell = (message: string, words = 'not the painter'): Promise<Delivered> => delivery.tell(talk.turn(), { agents: ['Site planner'], message, words })

it('sends the order they gave before he asked whom, also where they tapped again to answer', async () => {
  mind = async () => { await tell('Wait until Friday.'); return '' }
  await say('not the painter')
  expect(devices.sends.map(({ text }) => text)).toEqual(['Wait until Friday.\n\nWhat I said aloud to Chief: "tell the site one to wait until Friday … not the painter"'])
})

it('and never what nobody said, however often it is tried: after a few times it is told to ask', async () => {
  const why: string[] = []
  mind = async () => {
    why.length = 0
    for (let i = 0; i < 8; i++) { const given = await tell('Wait until Friday and paint the shed.'); if (!given.ok) why.push(given.why) }
    return 'What shall I tell it?'
  }
  expect(await say('not the painter')).toBe('What shall I tell it?')
  expect(why).toHaveLength(8)
  expect(why.slice(0, 4).every((one) => one.startsWith('"shed": nobody said that'))).toBe(true)
  expect(new Set(why.slice(4))).toEqual(new Set(['Refused too often. Nothing was sent, and nothing will be now: call no tool. Ask them one short question.']))
  expect(devices.sends).toEqual([])
})

it.each([
  ['no, open nothing', 'Open it tonight.'], ["no, don't open it", 'Open it tonight.'], ['not tonight', 'Open it tonight.'],
])('nor what they take back now: "%s" does not let "%s" through, though they had said just that', async (heard, message) => {
  talk.line({ touch: 'talk' })
  mind = async () => { await delivery.tell(talk.turn(), { agents: ['Site planner'], message: 'Open it tonight.', words: 'tell Site planner to open it tonight' }); return '' }
  await say('tell Site planner to open it tonight')
  expect(devices.sends).toHaveLength(1)
  mind = async () => { await delivery.tell(talk.turn(), { agents: ['Site planner'], message, words: heard }); return 'What shall I tell it?' }
  expect(await say(heard)).toBe('What shall I tell it?')
  expect(devices.sends).toHaveLength(1)
})

// A careless model had sent an old order behind "Don't.", and one that had gone a second time.
it.each(["Don't.", 'Đừng.', 'No, wait.', 'How is the painter?', 'Tell the painter to stop.'])('nor where they refuse, ask or order something else now: "%s"', async (now) => {
  mind = async () => { await tell('Wait until Friday.', now); return 'What shall I tell it?' }
  await say(now)
  expect(devices.sends.filter(({ text }) => /friday/i.test(text.split('\n')[0]!))).toEqual([])
})
it('nor where they refuse what he had asked back about in this very talk', async () => {
  mind = async () => 'Is that for Site planner, or for Site painter?'
  await say('tell the site one to use the blue picture')
  mind = async () => { await tell('Use the blue picture.', 'No, wait.'); return 'What shall I tell it?' }
  await say('No, wait.')
  expect(devices.sends).toEqual([])
})
it.each(['that was quick', 'I like the blue one.'])('nor once it has gone, whatever they say then: "%s"', async (now) => {
  mind = async () => { await tell('Wait until Friday.'); return 'Good.' }
  await say('not the painter')
  mind = async () => { await tell('Wait until Friday.', now); return 'Good.' }
  await say(now)
  expect(devices.sends).toHaveLength(1)
})
it.each(['the planner', 'both', 'Not Site painter.'])('but an answer to his question has it go: "%s"', async (now) => {
  mind = async () => { await tell('Wait until Friday.', now); return '' }
  await say(now)
  expect(devices.sends).toHaveLength(1)
})
it('and so has another agent that they name, once the first has it', async () => {
  mind = async () => { await tell('Wait until Friday.'); return '' }
  await say('not the painter')
  mind = async () => { await delivery.tell(talk.turn(), { agents: ['Site painter'], message: 'Wait until Friday.', words: 'the same for Site painter' }); return '' }
  await say('the same for Site painter')
  expect(devices.sends.map(({ agentId }) => agentId.replace(/-0000.*/, ''))).toEqual(['site planner', 'site painter'].map((name) => expect.stringContaining(name.split(' ')[1]!)))
})
