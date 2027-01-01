/** "Okay, and why?" behind an answer of Chief's own: that is asked of the answer, and not why the question is theirs. Nor is the question read a second time. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsSent } from './testing/fakes.js'
import { answerAskedWhy } from './thatOne.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, voices: number, asks: string[], says: string
const SPOKEN = 'For the sleepover board: one family ticket covering five guests, or a wristband per guest?', PICK = 'A wristband per guest, since nobody has to count heads.'
const OF_THAT = 'With this they ask why that is so', OF_THEIRS = 'They ask why this is theirs to decide'
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const heardAll = (): void => { const clip = devices.clips.at(-1); if (clip) { talk.line({ speaks: { id: clip.id, voice: 1, began: 1 } }); talk.line({ said: { id: clip.id, ok: true } }) } }
const say = async (text: string, answer: string): Promise<string> => {
  says = answer
  const from = devices.clips.length, id = `v${++voices}`
  talk.line({ perhaps: { id, text } }); await pass(700)
  talk.line({ heard: { id, text } }); await pass(3_000)
  const said = devices.clips.slice(from).map((one) => one.text.replace(/\[\w+\] ?/g, '')).join(' ')
  heardAll(); await pass(6_000)
  return said
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 1, 10, 0) })
  const dir = folder(), book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  reader = new FakeReader(); devices = new FakeDevices(); voices = 0; asks = []; says = ''
  const shop = reader.add('Shop')
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes, devices, log: () => {}, whom: async () => 3, orders: async () => false, delivery: openDelivery({ reader, decisions, devices }),
    session: { ask: async (text) => { asks.push(text); const out = `<say>${says}</say>`; return { text: out, tokens: 1, run: { out, ms: 1 } } }, close: async () => {} }, claims: readsSent(() => false),
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  decisions.add({ kind: 'design', agent: shop.id, message: reader.write(shop, 'agent', SPOKEN).n, question: 'A family ticket, or wristbands?', options: ['One family ticket covering five guests.', 'A wristband per guest.'], facts: ['The door has one helper'], spoken: SPOKEN, pick: 0, why: 'One price is easier.', topic: 'Sleepover board' })
  talk.line({ touch: 'next', decision: decisions.open()[0]!.id }); await pass(3_000); heardAll(); await pass(6_000)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

describe('"why?" behind an answer of Chief\'s', () => {
  it.each(['Okay, and why?', 'Why?', 'Why is that?', 'How come?', 'And why that?'])('"%s" is of that answer, with what the agent wrote beside it', async (why) => {
    expect(await say('What would be easier at the door?', PICK)).toBe(PICK)
    expect(await say(why, 'One helper only has to look at the wrist.')).toBe('One helper only has to look at the wrist.')
    expect(asks.at(-1)).toContain(OF_THAT); expect(asks.at(-1)).toContain(PICK); expect(asks.at(-1)).toContain('The door has one helper'); expect(asks.at(-1)).not.toContain(OF_THEIRS)
    expect(devices.sends).toEqual([])
  })
  it('the question is not read to them a second time, whoever puts it there', async () => {
    await say('What would be easier at the door?', PICK)
    expect(await say('Okay, and why?', `One helper only has to look at the wrist. ${SPOKEN}`)).toBe('One helper only has to look at the wrist.')
    expect(await say('And why?', `Shop only asked, and gave no reason. ${SPOKEN}`)).toBe('Shop only asked, and gave no reason.')
  })
  it('asked a second time it is still of that answer', async () => {
    await say('What would be easier at the door?', PICK); await say('Okay, and why?', 'One helper only has to look at the wrist.')
    await say('But why?', 'Counting five heads takes longer.')
    expect(asks.at(-1)).toContain(OF_THAT)
  })
  it('the question stays theirs to answer', async () => {
    await say('What would be easier at the door?', PICK); await say('Okay, and why?', 'One helper only has to look at the wrist.')
    await say('A wristband per guest.', 'Noted.')
    expect(devices.sends).toHaveLength(1)
  })
})
describe('"why?" that is of the question itself', () => {
  it('right behind the question', async () => {
    await say('Why?', 'Only you know the door.')
    expect(asks.at(-1) ?? '').not.toContain(OF_THAT)
  })
  it.each(['Why now?', 'Why me?', 'Why do you ask?', 'Why do I have to?'])('"%s", also behind an answer', async (why) => {
    await say('What would be easier at the door?', PICK); await say(why, 'Only you know the door.')
    expect(asks.at(-1)).not.toContain(OF_THAT)
  })
  it('and behind what Chief would do it is why Chief would', async () => {
    const view = await say('What would you do?', 'x'), n = asks.length
    expect(view).not.toBe('')
    await say('Why?', 'One price is easier to tell.')
    expect(asks.slice(n).join('')).not.toContain(OF_THAT)
  })
})
describe('what they ask the reason of', () => {
  const answer = { heard: 'What would be easier at the door?', said: PICK }
  it.each(['Why?', 'Okay, and why?', 'But why is that so?', 'Sao vậy?', 'Ủa, sao thế?'])('"%s": the answer', (why) => expect(answerAskedWhy(why, [answer])).toBe(PICK))
  it.each([
    ['Why now?', [answer]], ['Why not?', [answer]], ['Why is the door blue?', [answer]], ['Why?', []], ['Why?', [{ heard: '', said: SPOKEN }]], ['Why?', [{ heard: 'Tell Shop to paint the door.', said: 'Told Shop.' }]],
    ['Why?', [{ heard: 'What is new?', said: 'Shop asks: tickets, or wristbands?' }]], ['Why?', [{ ...answer, stands: { put: {} } }]], ['But why?', [answer, { heard: 'Why?', said: 'Shall I ask Shop?' }]],
  ])('"%s" is of no answer: %j', (why, past) => expect(answerAskedWhy(why, past)).toBeUndefined())
})
