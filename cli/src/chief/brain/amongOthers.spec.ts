/** Where others are about: what of theirs has an answer, and what others say goes to nobody (`isForUs` in talk.ts). Each case says what the judge finds. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys, readsSent } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, shop: ChiefAgent, clock: number, voices: number, odds: number | undefined, reply: string, delivery: Delivery, does: () => Promise<unknown>
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; reply = 'I see.'; does = async () => {}
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: delivery = openDelivery({ reader, decisions, devices }), devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => { await does(); return { text: `<say>${reply}</say>`, tokens: 1 } }), close: async () => {} }, log: () => {}, whom: async () => odds, now, claims: readsSent((one) => one === 'I see.') })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  for (let n = 0; n < 6; n++) await say('how is Shop')
})
afterEach(async () => { await talk.close(); decisions.stop() })

/** Chief's last word is out, and so long after it they have said this. */
const say = async (text: string, after = 2_000, isOut = true): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (isOut && last) talk.line({ said: { id: last.id!, ok: true } })
  clock += after
  talk.line({ heard: { id: `t${++voices}`, text, loud: -20 } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const people = async (): Promise<void> => { odds = -5; for (const one of ['they moved the desk over there', 'she is back on Thursday']) expect(await say(one)).toBe(''); odds = 4; talk.line({ over: 'silence' }) }
const ask = async (question: string, more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: shop.id, message: reader.write(shop, 'agent', question).n, question, options: ['Print it now', 'Wait with it'], facts: [], spoken: question, pick: 0, why: '', isPrivate: false, yes: 0, no: 1, ...more } as Parameters<Decisions['add']>[0])
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
const POSTER = 'The poster is ready. Print it?', VI = { options: ['In luôn', 'Khoan đã'] }

describe('where others are about', () => {
  beforeEach(people)
  it('what they ask of an agent is asked of it only once they say so: it may be a colleague that they ask', async () => {
    reply = '<say>Nobody has said that yet.</say>'
    for (const sure of [0.2, 1.5]) { odds = sure; expect(await say(`How many ${sure < 1 ? 'posters' : 'cards'} does Shop have left?`)).not.toContain("I'm asking"); talk.line({ over: 'silence' }) }
    expect(sent()).toEqual([])
  })
  it('a yes counts where Chief has said the question again', async () => {
    await ask(POSTER)
    expect(await say('Can you say that again?')).toContain('Print it?')
    await say('Yes.')
    expect(sent()).toEqual(['Print it now'])
  })
  // Right behind Chief's question, with a judge that is not sure or late, they are asked back once (silence.ts).
  it.each(['Not the dry stuff.', 'So let us go on with the next one.', 'You know what I mean, and then you do it.', 'Then put it up in the kitchen.', 'Cứ lấy đi.'])('"%s": to a question it is asked back, and nothing goes by it, nor behind an answer', async (words) => {
    odds = 0.6; reply = 'Shall I tell Shop to do that?'
    await ask(POSTER)
    expect([await say(words), sent()]).toEqual([expect.stringMatching(/\?$/), []])
    talk.line({ over: 'silence' }); clock += 120_000; talk.line({ touch: 'talk' }); reply = 'It paints the poster.'; await say('How is Shop?'); reply = 'Shall I tell Shop to do that?'
    // Right behind an answer of Chief's it may be to it: whatever is said then, nothing goes.
    await say(words)
    expect(sent()).toEqual([])
  })
  it('and what nobody can tell in time is no silence, and nothing goes', async () => {
    await ask(POSTER); odds = undefined
    expect([await say('Then I am in.'), sent()]).toEqual([expect.stringMatching(/\S/), []])
  })
  it('"Go ahead, read it to me." to that invitation has it read', async () => {
    await ask('The pay for Mina is ready. Raise it?', { isPrivate: true } as Partial<Decision>)
    expect([await say('Go ahead, read it to me.'), sent()]).toEqual([expect.stringMatching(/Raise it\?/), []])
  })
  it.each(['Read it, Docs.', 'Read it to Docs.', 'No, do not read it.', 'Đừng đọc.', 'No, not now.'])('keeps the offer covered even if the model repeats it after "%s"', async words => {
    const d = await ask('The fee is 83 dollars. Use the reserved account?', { isPrivate: true })
    reply = d.spoken
    expect(await say(words)).not.toMatch(/83|reserved account/i)
    expect(decisions.open()).toContainEqual(d)
    expect(sent()).toEqual([])
  })
  it('still answers an unrelated question after an offer', async () => {
    await ask('The fee is 83 dollars. Use the reserved account?', { isPrivate: true })
    reply = 'The cover is ready.'
    expect(await say('How is Docs doing?')).toBe(reply)
    expect(sent()).toEqual([])
  })
  it('a no with no verdict drops no order of theirs that is read back', async () => {
    await say('Tell Shop to delete the May photos.')
    odds = -5; await say('they moved the desk over there'); odds = undefined
    expect([await say('No.'), sent()]).toEqual(['', []])
    odds = 5; await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/delete the May photos/i)])
  })
  it('nor does a yes with no verdict choose one of several', async () => {
    await ask(POSTER); await ask('The label is ready. Print it?'); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
    odds = 5; expect(await say('What waits for me?')).toMatch(/\?$/)
    odds = -5; await say('they moved the desk over there'); odds = undefined
    expect([await say('Yes.'), sent()]).toEqual(['', []])
  })
  it('an order that a colleague says twice goes to nobody, though the model would send it', async () => {
    const words = 'Put the big poster in the window.'
    await say('How is Shop?'); odds = -4
    does = async () => { await delivery.tell(talk.turn(), { agents: ['Shop'], message: words, words }) }
    await say(words); await say(words)
    expect(sent()).toEqual([])
  })
  it.each(['Chief?', 'Hey Chief.', 'Chief, what is it about?', 'What is Shop doing?', 'How is Shop?', 'Shop làm tới đâu rồi?'])('"%s" is answered, whatever the judge thinks', async (words) => {
    odds = 0.1
    expect(await say(words)).not.toBe('')
  })
  it('what met silence goes at once when it is said again with the name', async () => {
    odds = 0.6
    expect(await say('Use the short title then.')).toBe('')
    await say('Tell Shop to use the short title.')
    expect(sent()).toEqual([expect.stringMatching(/use the short title/i)])
  })
  it('what the judge gave to the room is answered when it is said again', async () => {
    odds = -1; await say('the printer is out of paper again'); odds = -1.5; reply = 'It paints the poster.'
    expect([await say('it should be blue all over'), await say('it should be blue all over')]).toEqual(['', reply])
  })
  it.each(['Yes, twice.', 'No, in green.'])('"%s" answers what was just asked, with more in it: it does not meet silence', async (words) => {
    odds = 0.6; await ask(POSTER)
    expect([await say(words), sent()]).toEqual([expect.stringMatching(/\S/), []])
  })
  it.each(['Right, shop, and the curtains in white.', 'Yeah, a little shop and it is perfect.', 'Yes, see you at three.'])('"%s", with a name in it that is a word there: the judge is asked before anything is asked back', async (words) => {
    await ask(POSTER); odds = -4; reply = 'Shall I tell Shop to do that?'
    expect([await say(words), sent()]).toEqual(['', []])
  })
  it.each(['Docs, stop the tests.', 'Hey Docs, stop the tests.', 'Docs, use the blue one.', 'Docs, dừng test đi.'])('"%s", with an agent called first, never meets silence, to a question of another or to none', async (words) => {
    odds = undefined; await ask(POSTER)
    expect(await say(words)).not.toBe('')
    talk.line({ over: 'silence' }); talk.line({ touch: 'talk' }); await say('How is Shop?'); odds = 0.6
    expect(await say(words)).not.toBe('')
  })
  it.each(['The shop, it needs new curtains.', 'My shop, it closes at six.', 'So, shop, then lunch.', 'Right, shop, and the curtains in white.'])('"%s" calls no agent: the judge is asked', async (words) => {
    await say('How is Docs?'); odds = -4
    expect([await say(words), sent()]).toEqual(['', []])
  })
  it.each(['On Friday.'])('"%s", which the judge is against, is taken once it is said again, after a touch too', async (words) => {
    await ask(POSTER); odds = -2.5
    expect(await say(words)).toBe('')
    talk.line({ touch: 'talk' })
    expect(await say(words)).not.toBe('')
  })
  it.each(['On Friday.', 'Not before Monday.', 'The first one.'])('"%s", an answer of their own, is said back, also where the judge is in doubt', async (words) => {
    await ask(POSTER); odds = 1.2
    expect(await say(words)).not.toBe('')
    talk.line({ over: 'silence' }); await ask('The label is ready. Print it?'); odds = 0.4
    expect([await say(words), sent()]).toEqual([expect.stringMatching(/\?$/), []])
  })
  it.each(['Will do.', 'Shall we split the bill?', 'Give me your half later.'])('but "%s", right after something went, does', async (words) => {
    await say('Tell Shop to print the poster.'); odds = -3
    expect(await say(words)).toBe('')
  })
  it.each(['Cancel that.', "Don't send that.", 'Take that back.', 'Hủy đi.', 'Đừng gửi.'])('"%s", right after something went, never meets silence', async (words) => {
    await say('Tell Shop to print the poster.'); expect(sent()).toHaveLength(1)
    odds = 0.6
    expect(await say(words)).not.toBe('')
  })
  it.each(['Tell Shop to use blue.', 'Ask the shop to use blue.'].flatMap((words) => [[words, 4, ['Use blue.']], [words, 0.6, ['Use blue.']], [words, -3, []], [words, undefined, []]] as const))('"%s", an order by name, goes where the judge has it for Chief, and else to nobody: %s', async (words, says, goes) => {
    await say('How is Docs?'); odds = says
    await say(words)
    expect(sent()).toEqual(goes)
  })
  it.each(['Actually, cancel that.', 'Sorry, cancel that.', 'Scratch that.', 'I changed my mind.', 'Bỏ đi.'])('"%s" stops what just went, too', async (words) => {
    await say('Tell Shop to print the poster.'); odds = 0.6
    expect(await say(words)).not.toBe('')
  })
  it.each([['Print it now.', 'Print it now'], ['Wait with it, please.', 'Wait with it']])('"%s", an answer to what was just asked, goes', async (words, goes) => {
    odds = 0.6; await ask(POSTER); await say(words)
    expect(sent()).toEqual([expect.stringContaining(goes)])
  })
  it.each(['Later.', 'Let me think about it.', 'Can you say that again?', 'What would you do?'])('"%s", to what was just asked, is answered', async (words) => {
    odds = 0.6; await ask(POSTER)
    expect([await say(words), sent()]).toEqual([expect.stringMatching(/\p{L}/u), []])
  })
})

describe('alone nothing changes', () => {
  it.each(['Then put it up in the kitchen.', 'Is it done?', 'Make it blue then.'])('"%s" is answered', async (words) => {
    odds = 0.6
    expect(await say(words)).not.toBe('')
  })
  it('a yes is a yes', async () => { await ask(POSTER); await say('Yes.'); expect(sent()).toEqual(['Print it now']) })
})

describe.each([['heard before', true], ['nobody heard yet', false]] as const)('what takes back, said to somebody else (%s): nobody is stopped', (_, isPeople) => {
  it.each(['Never mind.', 'Cancel that.'].flatMap((words) => [-5, -1].map((sure) => [words, sure] as const)))('"%s" %s', async (words, sure) => {
    if (isPeople) await people()
    odds = 4; await say('tell Shop to print the poster'); if (!sent().length) await say('Yes, Shop.')
    expect(sent()).toHaveLength(1)
    odds = sure as number
    const next = await say(words, 20_000)
    expect([next, sent().slice(1)]).toEqual([next, []])
  })
})
