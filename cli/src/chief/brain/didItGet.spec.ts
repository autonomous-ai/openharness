/** "Did Shop get that?": that is what was just spoken of, and not whatever Shop was told last. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { plain } from './heard.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, site: ChiefAgent, docs: ChiefAgent, shop: ChiefAgent
/** What the model does, and says. */
let eager: (() => Promise<unknown>) | undefined, answer: string
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices()
  ;[site, docs, shop] = ['Site', 'Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  eager = undefined; answer = 'The cloth pouch, at five: lighter and cheaper than the wooden case.'
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => { await eager?.(); return { text: `<say>${answer}</say>`, tokens: 1 } }), close: async () => {} }, log: () => {}, bears: async () => [] })
})
afterEach(async () => { await talk.close(); decisions.stop() })

let voices = 0
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `s${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((one) => one.text.replace(/^\[\w+\] /, '')).join(' ')
}
/** They ask, and hear something. */
const hear = async (text: string): Promise<string> => { const from = devices.clips.length; const said = await say(text); await devices.until(() => devices.clips.length > from); return said || devices.clips.slice(from).map((one) => one.text.replace(/^\[\w+\] /, '')).join(' ') }
const ask = async (question: string, more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: shop.id, message: reader.write(shop, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1, ...more })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)

const order = async (to: string, message: string): Promise<void> => {
  eager = async () => { await delivery.tell(talk.turn(), { agents: [to], message, words: `tell ${to} to ${message.toLowerCase()}` }) }
  await say(`Tell ${to} to ${message.replace(/^./u, (one) => one.toLowerCase())}`)
  eager = undefined
  expect(sent().at(-1)?.replace(/\.$/u, '')).toBe(message.replace(/\.$/u, ''))
}
const TRAILER = 'Reserve the red trailer for Saturday.'
/** An order of a talk before this one. */
const before = async (to = 'Shop'): Promise<void> => { await order(to, TRAILER); const { ends } = devices; talk.line({ over: 'end' }); await devices.until(() => devices.ends >= ends) }
const pouch = (): Promise<Decision> => ask('Cloth pouch at five, or wooden case at nine?', { options: ['Cloth pouch at five', 'Wooden case at nine'], topic: 'Kit packaging', kind: 'choice' as never, yes: undefined, no: undefined })
const ASKS = ['Did Shop get that?', 'Does Shop know that?', 'Does Shop know?', 'Does Shop have that?', 'Is that with Shop?', 'Has Shop got it yet?', 'Shop nhận được chưa?', 'Shop biết chưa?']

describe('what they only spoke of did not go, whatever that agent was told before', () => {
  it.each(ASKS)('a choice that got advice, and nothing was sent: "%s"', async (asks) => {
    await before(); await pouch()
    await say('Which would be easier for a child to carry?'); answer = 'The cloth pouch is the one that fits the budget.'; await say('The cloth pouch wins.')
    expect(sent()).toEqual([TRAILER])
    expect([await hear(asks), sent()]).toEqual([expect.stringMatching(/^(?:Shop doesn't have that yet|Shop chưa nhận được lời đó)\. (?:Do you mean the|Ý là) cloth pouch at five, .*wooden case at nine\?$/), [TRAILER]])
    await say('The cloth pouch.')
    expect(sent()).toEqual([TRAILER, expect.stringMatching(/^Cloth pouch at five/)])
  })
  it.each(['The cloth pouch?', 'The cloth pouch sounds right to me.', 'I like the cloth pouch better.', 'Probably the cloth pouch.', 'The case is too heavy.', 'I hate the pouch.'])('"%s" is of that as well, for it or against it', async (words) => {
    await before(); await pouch(); answer = 'It fits the budget.'; await say(words)
    expect([await hear('Did Shop get that?'), sent()]).toEqual([expect.stringMatching(/^Shop doesn't have that yet\. Do you mean the cloth pouch at five, or the wooden case at nine\?$/), [TRAILER]])
  })
  it('an order that is held for a busy agent is not told as one that it has', async () => {
    devices.taking = async () => ({ ok: true, held: true, id: 'h1' }) as never
    await before(); await say('How long is the trailer?')
    expect(await hear('Did Shop get that?')).toMatch(/Shop is busy, and gets it when it finishes\.$/)
  })
  it.each(['Did both of them get that?', 'Did they both get that?', 'Do both have that?', 'Did they get that?', 'Hai bên nhận được chưa?'])('one word to two of them: "%s", and both have it, no more', async (asks) => {
    await say('Tell Shop and Site to close early on Friday.'); expect(sent()).toHaveLength(2)
    answer = 'Both are at work on it now.'
    expect(await hear(asks)).toMatch(/^Shop (?:and|với|và) Site (?:both )?(?:have it|have that|nhận được rồi|đều nhận được rồi).*close early on Friday\.$/)
  })
  it.each(['Shop should know that.', 'Shop should get that.'])('"%s", and whether it does: nothing goes before their yes', async (words) => {
    await before(); await say(words)
    expect([await hear('Does Shop know that?'), sent()]).toEqual([expect.stringMatching(/^Shop doesn't have that yet\. .*\?$/), [TRAILER]])
  })
  it.each(ASKS)('a wish of theirs that went nowhere: "%s"', async (asks) => {
    await before(); await say('The trailer should be washed on Friday.')
    expect([await hear(asks), sent()]).toEqual([expect.stringMatching(/^(?:Shop doesn't have that yet|Shop chưa nhận được lời đó)\. .*Shop.*washed on Friday.*\?$/i), [TRAILER]])
  })
  it.each(['Can you tell Shop to wash the trailer on Friday?', 'Could Shop wash the trailer on Friday?'])('nor what they asked for in a question: "%s"', async (words) => {
    await before(); await say(words)
    if (sent().length === 1) expect([await hear('Did Shop get that?'), sent()]).toEqual([expect.stringMatching(/^Shop doesn't have that yet\. .*wash the trailer on Friday.*\?$/i), [TRAILER]])
  })
  it('what names another agent is not offered to this one', async () => {
    await before(); await say('Docs should use the small picture.')
    const said = await hear('Did Shop get that?')
    expect(said).toMatch(/^That did not go to Shop/)
  })
  it.each(['Did Shop get that?', 'Does Shop know that?', 'Is that with Shop?'])('what went to another is told as that: "%s"', async (asks) => {
    await before(); await order('Site', 'Paint the door green.')
    const said = await hear(asks)
    expect(said).not.toMatch(/Shop has it/)
    expect(said).toMatch(/Site/)
  })
  it.each(['Did Shop get that?', 'Does Shop know that?'])('only asked about here: what went last is told with its time, and as that: "%s"', async (asks) => {
    await before(); await pouch(); await say('Which would be easier for a child to carry?')
    expect(await hear(asks)).toMatch(/^Nothing to Shop in this talk\. The last was .*reserve the red trailer for Saturday/)
  })
})
describe('what did arrive is told with what it was', () => {
  it.each(ASKS)('"%s"', async (asks) => {
    await order('Shop', TRAILER)
    expect(await hear(asks)).toMatch(/^(?:Shop has it: reserve the red trailer for Saturday\.|Shop nhận được rồi: reserve the red trailer for Saturday\.)/i)
  })
  it('behind what they only asked in between as well, and behind a thank you', async () => {
    await order('Shop', TRAILER); await say('How long is the trailer?'); await say('Thanks.')
    expect(await hear('Did Shop get that?')).toBe('Shop has it: reserve the red trailer for Saturday.')
  })
  it.each(['Later.', 'Good morning.', 'One moment.', "I'm tired today.", 'That was quick.', 'A bit louder.', 'Read that again.', 'Never mind.', 'Skip that one.', "I'm off to lunch.", 'I like that.', "That's all for now.", 'Để sau.', 'Nói to lên chút.', 'Wait a second.', "Let's see.", 'I have to go now.', "I'd like to think about it.", 'It should be fine.', 'I should sleep.', 'I need to take this call.', "Let's go on."])('nor is a word like "%s" behind the order "that"', async (words) => {
    await order('Shop', TRAILER); answer = 'All right.'; await say(words)
    expect([await hear('Did Shop get that?'), sent()]).toEqual(['Shop has it: reserve the red trailer for Saturday.', [TRAILER]])
  })
  it('an answer of theirs', async () => {
    await pouch(); await say('The wooden case at nine.')
    expect(sent()).toEqual([expect.stringMatching(/^Wooden case at nine/)])
    expect(await hear('Did Shop get that?')).toMatch(/^Shop has it: wooden case at nine/i)
  })
  it('a talk later, where nothing else was spoken of', async () => {
    await before()
    expect(await hear('Did Shop get my message?')).toBe('Shop has it: reserve the red trailer for Saturday.')
  })
})
