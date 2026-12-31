/** A yes counts by itself, and with its agent's name in it, whoever else is about (byName.ts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { obeys, FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, shop: ChiefAgent, clock: number, voices: number, odds: number | undefined, reply: string
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; reply = 'I see.'
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  const delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async (_, options) => { const text = `<say>${reply}</say>`; options?.onText?.(text, false); return { text, tokens: 1 } }), close: async () => {} }, log: () => {}, whom: async () => odds, now })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  for (let n = 0; n < 6; n++) await say('how is Shop')
})
afterEach(async () => { await talk.close(); decisions.stop() })

/** Chief's last word is out, and so long after it they have said this. */
const say = async (text: string, after = 2_000, isOut = true, isPaused = false): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (isOut && last) talk.line({ said: { id: last.id!, ok: true } })
  clock += after
  if (isPaused) {
    const from = devices.readies.length
    talk.line({ perhaps: { id: `t${voices + 1}`, text, loud: -20 } })
    await devices.until(() => devices.readies.length > from)
    for (let n = 0; n < 20; n++) await new Promise((done) => setImmediate(done))
  }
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
const SECRET = { isPrivate: true, topic: 'Pay review for Omar' }
const VI = { options: ['In luôn', 'Khoan đã'] }, DEAR = { options: ['Yes', 'No'] }

describe('alone, a yes is a yes', () => {
  it.each([['Yes.', 'Print it now'], ['No.', 'Wait with it'], ['Yes, Shop.', 'Print it now']])('"%s" goes at once', async (yes, goes) => {
    await ask('The poster is ready. Print it?'); await say(yes)
    expect(sent()).toEqual([goes])
  })
})

describe('nobody knows whether their words got there', () => {
  const lost = async (): Promise<void> => {
    devices.taking = async () => ({ ok: true, held: true, id: 'h1' }); await say('Tell Shop to add the logo.')
    talk.line({ sent: { id: 'h1', agentId: shop.id, ok: false, unknown: true } }); await devices.until(() => devices.clips.at(-1)!.text === "I can't tell whether Shop got your message.")
    devices.taking = async () => ({ ok: true })
  }
  it('at home a yes sends them once more', async () => { await lost(); await say('Yes.'); expect(sent()).toEqual(['Add the logo.', 'Add the logo.']) })
  it.each(['Yes.', 'Yes, Shop.'])('where people are about "%s" sends it once more', async (yes) => {
    await people(); talk.line({ touch: 'talk' }); await lost(); expect(sent()).toEqual(['Add the logo.'])
    await say(yes); expect(sent()).toEqual(['Add the logo.', 'Add the logo.'])
  })
})
it.each([['Yes, tomorrow.', ['Print it now', 'Wait with it']], ['Ừ, mai nhé.', ['In luôn', 'Khoan đã']]])('nor does "%s" go as a bare yes at home', async (heard, options) => {
  const isVi = options[0] === 'In luôn'
  await ask(isVi ? 'Xong tấm áp phích rồi. In luôn nhé?' : 'The poster is ready. Print it?', { options }); await say(heard)
  if (!sent().length) await say(isVi ? 'Ừ.' : 'Yes.')
  expect(sent()).toEqual([expect.stringMatching(/tomorrow|mai/)])
})

describe('where others are about it is one too, with the name and without', () => {
  beforeEach(people)
  it.each([['Yes.', 'Print it now'], ['No.', 'Wait with it'], ['Go ahead.', 'Print it now'], ['Yes, Shop.', 'Print it now'], ['Yep, that one is for Shop.', 'Print it now'], ['Yes, tell Shop.', 'Print it now'], ['Sure, Shop can go.', 'Print it now'], ['Yes, Shop, print it.', 'Print it now'], ['Yes, Shop can print it.', 'Print it now'], ['Yeah, print it now, Shop.', 'Print it now']])('"%s" goes at once', async (yes, goes) => {
    await ask('The poster is ready. Print it?')
    expect(devices.clips.at(-1)!.text).toBe('The poster is ready. Print it?')
    expect(await say(yes)).not.toContain('?')
    expect(sent()).toEqual([goes])
  })
  it.each(['Ừ.', 'Đúng rồi gửi cho shop đi', 'Ừ, để Shop làm đi em.', 'Ừ, Shop in đi.'])('"%s" too', async (yes) => {
    await ask('Xong tấm áp phích rồi. In luôn nhé?', VI); await say(yes)
    expect(sent()).toEqual(['In luôn'])
  })
  it('after they had asked something about it, and others had spoken', async () => {
    await ask('The poster is ready. Print it?')
    reply = 'Forty a month.'; expect(await say('What does it cost?')).toBe(reply)
    odds = -5; expect(await say('the desk was heavy')).toBe(''); odds = 4
    await say('Yes.')
    expect(sent()).toEqual(['Print it now'])
  })
  it.each(['Yes, but not before Monday.', 'Yes, Shop, but only the small one.', 'Yes, after lunch.', 'Yes, tomorrow.', 'Yes, twice.', 'Yes, but Shop should wait until Monday.'])('a yes with a limit, "%s", never goes without it', async (heard) => {
    await ask('The poster is ready. Print it?')
    const limit = heard.replace(/^\w+, (?:Shop, )?(?:but )?(?:Shop should )?|\.$/g, '')
    await say(heard)
    if (!sent().length) await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(new RegExp(limit, 'i'))])
  })
  it('it answers what was read back as well: their own words go', async () => {
    expect([await say('Tell Shop to delete the May photos.'), sent()]).toEqual(['Should I ask Shop to delete the May photos?', []])
    await say('Yep, that one is for Shop.')
    expect(sent()).toEqual([expect.stringMatching(/delete the May photos/i)])
  })
  it('what cannot be taken back is asked aloud once, and goes with their yes to that', async () => {
    await ask('Delete the old branch?', DEAR)
    expect([await say('Yes.'), sent()]).toEqual(['Should I ask Shop to delete the old branch?', []])
    await say('Yes.')
    expect(sent()).toHaveLength(1)
  })
  it.each(['No.', 'No, wait with it.', "Don't.", 'Không.'])('"%s", to what was read back, has nothing deleted', async (no) => {
    await ask('Delete the old branch?', DEAR); await say('Yes, Shop.')
    await say(no)
    expect(sent().join()).not.toMatch(/delete|yes/i)
  })
  it('an order with a yes before it stays an order', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes, and tell Docs to wait for Mina.')
    expect(sent().filter((one) => one !== 'Print it now')).toEqual([expect.stringMatching(/wait for Mina/i)])
  })
  it('one that names another agent is no yes to this one', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes, Docs.')
    expect(sent()).toEqual([])
  })
  it.each(['Yes, Shop is open till six.', "Shop? Yeah, I'll call them.", 'Yes, the shop closes at ten.'])('"%s", which the judge gives to the room, sends nothing', async (said) => {
    await ask('The poster is ready. Print it?'); odds = -5
    expect([await say(said), sent()]).toEqual(['', []])
  })
  // They go on before that yes has gone.
  it('a yes with the name, and a question a second later: it goes once', async () => {
    const takes = devices.take.bind(devices)
    let took = (): void => {}
    devices.take = async (id) => { await new Promise<void>((done) => { took = done }); return await takes(id) }
    await ask('The poster is ready. Print it?')
    clock += 2_000
    talk.line({ heard: { id: 'one', text: 'Yes, Shop.', ms: 100, loud: -20 } })
    for (let n = 0; n < 20; n++) await new Promise((done) => setImmediate(done))
    clock += 1_000
    devices.take = takes
    talk.line({ heard: { id: 'two', text: 'How many orders came in?', ms: 100, loud: -20 } })
    took()
    await devices.until(() => devices.sends.length > 0)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    expect(sent()).toEqual(['Print it now'])
  })
})

describe('a private one', () => {
  const OUT = 'Raise his pay?'
  it('is no secret at home: it is said at once', async () => {
    await ask(OUT, SECRET)
    expect(devices.clips.at(-1)!.text).toBe(OUT)
  })
  describe('where others are about', () => {
    beforeEach(people)
    it.each(['Yes.', 'Sure.', 'Read it to me.', 'Yes, Shop.', 'Yes, Shop, read it.', 'Shop, read it to me.', 'Read it aloud, Shop.', 'Ờ, Shop, đọc đi em.'])('"%s" reads it out at once, and answers nothing', async (yes) => {
      await ask(OUT, SECRET)
      expect(devices.clips.at(-1)!.text).not.toContain('pay')
      expect([await say(yes), sent()]).toEqual([expect.stringContaining(OUT), []])
    })
    it.each(['His pay, that is fine.', 'The pay, go ahead with it.'])('"%s": nothing is said of it as if it were done', async (words) => {
      await ask('Raise his monthly pay in spring?', SECRET); reply = 'Then his monthly pay is raised in spring, Shop will do it.'
      expect([await say(words), sent()]).toEqual([expect.not.stringContaining('will do it'), []])
    })
    it.each(['No.', 'Yes, Docs.'])('"%s" opens nothing', async (said) => {
      await ask(OUT, SECRET)
      expect([await say(said), sent()]).toEqual([expect.not.stringContaining('pay'), []])
    })
    it('what somebody else said opens nothing', async () => {
      await ask(OUT, SECRET); odds = -5
      expect([await say('Yes, Shop is open till six.'), sent()]).toEqual(['', []])
    })
    it.each(['What about Pay for Mina?', "What about Mina's pay?", 'Let me hear Pay for Mina.', 'Okay, read me the one about the pay for Mina.', 'Pay for Mina, đọc đi em.', 'Lương với Pay for Mina là sao?'])('its own topic is as good as the name for hearing it, and answers nothing: "%s"', async (words) => {
      const d = await ask(OUT, { ...SECRET, topic: 'Pay for Mina', options: ['Raise it', 'Leave it'] }); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
      expect(await say('What is waiting?')).toBe('Shop has a question for you. Want to hear it?')
      expect([await say(words), sent()]).toEqual([expect.stringContaining(OUT), []])
      expect([sent(), decisions.get(d.id)!.call]).toEqual([[], undefined])
    })
    it.each([['Pay for Mina', 'What about the pay?'], ['Pay for Mina', 'What about Mina?'], ['Price', 'What about the price?'], ['Pay for Mina', "Don't read Pay for Mina out, okay?"], ['Pay for Mina', 'He asked what the pay was for Mina.'], ['Pay for Mina', 'I read about the pay for Mina.']])('a word of the topic "%s" is not, nor what only tells of it: "%s" opens nothing', async (topic, words) => {
      await ask(OUT, { ...SECRET, topic }); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
      await say('What is waiting?')
      expect([await say(words), sent()]).toEqual([expect.not.stringContaining(OUT), []])
    })
    it('nor is the topic where another one that waits may be meant', async () => {
      await ask(OUT, { ...SECRET, topic: 'Pay for Mina' }); await ask('Send the list?', { topic: 'Pay for Mina in May' }); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
      expect([await say('What about Pay for Mina?'), sent()]).toEqual([expect.not.stringContaining(OUT), []])
    })
    it.each([['Yes.', true], ['Yes, read it to me.', true], ['No.', false], ['Yes, Shop is open till six.', false]])('the voice of what Chief offered is made as they pause behind a yes: "%s"', async (words, isMade) => {
      const d = await ask(OUT, SECRET); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' }); await say('What needs me?')
      const from = devices.made.length, heard = devices.pieces.length
      talk.line({ perhaps: { id: 'p', text: words } }); await devices.until(() => devices.readies.some(([id]) => id === 'p'))
      expect([devices.made.slice(from).some((one) => one.includes(d.spoken)), devices.pieces.length]).toEqual([isMade, heard])
    })
    it.each(['Yes.', 'Okay.'])('but not where somebody else in the room said it: no word of a private one leaves for that: "%s"', async (words) => {
      const d = await ask(OUT, SECRET); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' }); await say('What needs me?')
      const from = devices.made.length
      odds = -5
      expect(await say(words, 2_000, true, true)).toBe('')
      expect(devices.made.slice(from).filter((one) => one.includes(d.spoken))).toEqual([])
    })
    it.each(['Raise his pay. That waits for you.', 'And what would his pay be?'])('nor does what the model says of one that only they may hear: "%s"', async (words) => {
      await ask(OUT, SECRET); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' }); reply = words
      const from = devices.made.length
      await say('Is the lamp in today?', 2_000, true, true)
      expect(devices.made.slice(from).filter((one) => one.includes('pay'))).toEqual([])
    })
    it('what Chief offers aloud is heard at a yes, and only then', async () => {
      const d = await ask(OUT, SECRET); talk.line({ over: 'silence' })
      talk.line({ touch: 'talk' })
      expect(await say('What needs me?')).toBe('Shop has a question for you. Want to hear it?')
      expect([await say('Yes.'), sent()]).toEqual([expect.stringContaining(d.spoken), []])
    })
  })
})
