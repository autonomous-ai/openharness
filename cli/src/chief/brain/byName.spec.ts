/** Where others are about a yes or a no counts with the agent's name; at home it does by itself (byName.ts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SAID } from './speech.js'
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
const CUE = 'To confirm, say “yes, Shop.”', CUE_NO = 'To confirm, say “no, Shop.”', CUE_VI = 'Để xác nhận, nói “ừ, Shop”.'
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
  it('where people are about the yes has the name', async () => {
    await people(); talk.line({ touch: 'talk' }); await lost(); await say('Yes.'); expect(sent()).toEqual(['Add the logo.'])
    await say('Yes, Shop.'); expect(sent()).toEqual(['Add the logo.', 'Add the logo.'])
  })
})
it.each([['Yes, tomorrow.', ['Print it now', 'Wait with it']], ['Ừ, mai nhé.', ['In luôn', 'Khoan đã']]])('nor does "%s" go as a bare yes at home', async (heard, options) => {
  const isVi = options[0] === 'In luôn'
  await ask(isVi ? 'Xong tấm áp phích rồi. In luôn nhé?' : 'The poster is ready. Print it?', { options }); await say(heard)
  if (!sent().length) await say(isVi ? 'Ừ.' : 'Yes.')
  expect(sent()).toEqual([expect.stringMatching(/tomorrow|mai/)])
})

describe('where others are about', () => {
  beforeEach(people)
  it.each([['Yes.', CUE, 'Yes, Shop.', 'Print it now'], ['No.', CUE_NO, 'No, Shop.', 'Wait with it'], ['Go ahead.', CUE, 'Tell Shop yes.', 'Print it now']])('"%s" sends nothing, and goes with the name', async (bare, cue, named, goes) => {
    await ask('The poster is ready. Print it?')
    expect([await say(bare), sent()]).toEqual([cue, []])
    await say(named)
    expect(sent()).toEqual([goes])
  })
  it.each([['Yes.', CUE, 'Yes, Shop.', 'Print it now'], ['No.', CUE_NO, 'No, Shop.', 'Wait with it']])('"%s" after they had asked something about it, and heard that, needs the name once and no more', async (bare, cue, named, goes) => {
    await ask('The poster is ready. Print it?')
    reply = 'Forty a month.'; expect(await say('What does it cost?')).toBe(reply)
    odds = -5; expect(await say('are we going for lunch now')).toBe(''); odds = 4
    expect([await say(bare), sent()]).toEqual([cue, []])
    await say(named)
    expect(sent()).toEqual([goes])
  })
  it('in Vietnamese too', async () => {
    await ask('Xong tấm áp phích rồi. In luôn nhé?', VI)
    expect([await say('Ừ.'), sent()]).toEqual([CUE_VI, []])
    await say('Ừ, Shop.')
    expect(sent()).toEqual(['In luôn'])
  })
  it('with the name at once there is no second sentence', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes, Shop.')
    expect(sent()).toEqual(['Print it now'])
  })
  it.each(['Yep, that one is for Shop.', 'Yes, tell Shop.', 'Sure, Shop can go.', 'Yes, Shop, print it.', 'Yes, Shop can print it.', 'Yeah, print it now, Shop.'])('"%s" is the yes, and no message', async (yes) => {
    await ask('The poster is ready. Print it?'); await say(yes)
    expect(sent()).toEqual(['Print it now'])
  })
  it.each(['Đúng rồi gửi cho shop đi', 'Ừ, để Shop làm đi em.', 'Ừ, Shop in đi.'])('"%s" is one too', async (yes) => {
    await ask('Xong tấm áp phích rồi. In luôn nhé?', VI); await say(yes)
    expect(sent()).toEqual(['In luôn'])
  })
  it.each([
    ['Yes, but not before Monday.', 'Yes, Shop.'], ['Yes, Shop, but only the small one.', 'Yes, Shop.'], ['Yes, after lunch.', 'Tell Shop yes.'], ['Yes, tomorrow.', 'Yes, Shop.'], ['Yes, twice.', 'Yes, Shop.'], ['Yes, in green.', 'Yes, Shop.'], ['Yes, if the tests are green.', 'Yes, Shop.'],
  ])('a yes with a limit, "%s", is read back with it, and the limit goes', async (heard, named) => {
    await ask('The poster is ready. Print it?')
    const limit = heard.replace(/^\w+, (?:Shop, )?|\.$/g, '')
    expect([await say(heard), sent()]).toEqual([expect.stringMatching(new RegExp(`^Shall I tell Shop: .*${limit}\\?(?: To confirm, say “yes, Shop.”)?$`, 'i')), []])
    await say(named)
    expect(sent()).toEqual([expect.stringMatching(new RegExp(limit, 'i'))])
  })
  it.each(['Ừ, nhưng để thứ Hai.', 'Ừ, nhưng bảo Shop để đến thứ Hai.', 'Ừ Shop, mà chỉ in một tấm thôi.', 'Được, chiều mai nha.', 'Ừ, mai nha.'])('"%s" too', async (heard) => {
    await ask('Xong tấm áp phích rồi. In luôn nhé?', { ...VI, topic: 'Áp phích' })
    const said = await say(heard), limit = heard.replace(/^\p{L}+(?: Shop)?, |(?: nha)?\.$/gu, '')
    expect([said, sent()]).toEqual([expect.stringContaining(limit), []])
    await say('Ừ, Shop.')
    expect(sent()).toEqual([expect.stringContaining(limit)])
  })
  it('the limit counts also where the name was asked for just before', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes.')
    expect(await say('Yes, but not before Monday.')).toContain('not before Monday')
    await say('Yes, Shop.')
    expect(sent()).toEqual([expect.stringContaining('not before Monday')])
  })
  it('and to an order of theirs that was read back', async () => {
    await say('Tell Shop to delete the May photos.'); await say('Yes, but only the old ones.'); await say('Yes, Shop.')
    for (const one of sent()) expect(one).toMatch(/only the old ones/)
  })
  it('"Yes, but Shop should wait until Monday." goes as they said it', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes, but Shop should wait until Monday.')
    if (!sent().length) await say('Yes, Shop.')
    expect(sent()).toEqual([expect.stringContaining('wait until Monday')])
  })
  it('it answers what was read back as well: their own words go', async () => {
    await say('Tell Shop to delete the May photos.'); await say('Yep, that one is for Shop.')
    expect(sent()).toEqual([expect.stringMatching(/delete the May photos/i)])
  })
  it('an order with a yes before it stays an order', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes, and tell Docs to wait for Mina.')
    expect(sent().filter((one) => one !== 'Print it now')).toEqual([expect.stringMatching(/wait for Mina/i)])
  })
  it('the question says whose it is', async () => {
    await ask('The poster is ready. Print it?')
    expect(devices.clips.at(-1)!.text).toBe('Shop asks: The poster is ready. Print it?')
    talk.line({ over: 'silence' }); await ask('Print it for Shop?')
    expect(devices.clips.at(-1)!.text).toBe('Print it for Shop?')
  })
  it('the name is asked for once: another yes without it hears nothing, and the name still counts', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes.')
    expect([await say('Yes.', 1_500), sent()]).toEqual(['', []])
    await say('Yes, Shop.')
    expect(sent()).toEqual(['Print it now'])
  })
  it.each(['Yes, print it.', 'Print it now.'])('"%s", an answer in words of its own, goes as ever', async (own) => {
    await ask('The poster is ready. Print it?'); await say(own)
    expect(sent()).toHaveLength(1)
  })
  it('an order with the name goes at once', async () => {
    await say('Tell Shop to use the short title.')
    expect(sent()).toEqual([expect.stringMatching(/use the short title/i)])
  })
  it('nor does an order need the name where nothing was asked, or something else was', async () => {
    await say('Tell Shop to wait.'); await ask('The poster is ready. Print it?'); await say('Tell Docs to stop.')
    expect(devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)).toEqual(['Shop: Wait.', 'Docs: Stop.'])
  })
  // They go on before that yes has gone: its name is out of its words by then, and it counts all the same.
  it('a yes with the name, and a question a second later: it goes once, and is not asked for the name', async () => {
    const takes = devices.take.bind(devices)
    let took = (): void => {}
    devices.take = async (id) => { await new Promise<void>((done) => { took = done }); return await takes(id) }
    await ask('The poster is ready. Print it?')
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
    const from = devices.clips.length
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
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).not.toMatch(/To confirm/)
  })
  it('without a verdict of the judge a bare yes sends nothing, and one with the name goes', async () => {
    odds = -5; await say('she is back on Thursday'); odds = 4
    await ask('The poster is ready. Print it?'); odds = -5; await say('they moved the desk over there'); odds = undefined
    expect([await say('Yes.'), sent()]).toEqual([CUE, []])
    await say('Yes, Shop.')
    expect(sent()).toEqual(['Print it now'])
  })
  it('what cannot be taken back is read back whole, and goes with the name alone', async () => {
    const READ = 'Should I ask Shop to delete the old branch?'
    await ask('Delete the old branch?', DEAR)
    expect(await say('Yes.')).toBe(`${READ} ${CUE}`)
    expect([await say('Yes.', 1_500), sent()]).toEqual(['', []])
    await say('Yes, Shop.')
    expect(sent()).toHaveLength(1)
  })
  it.each(['No.', 'No, Shop.', 'No, wait with it.', "Don't.", 'No, the other one.', 'Không.'])('"%s", to what was read back, sends nothing', async (no) => {
    await ask('Delete the old branch?', DEAR); await say('Yes, Shop.')
    await say(no)
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it.each(['No.', 'No, Shop.', "No, don't."])('"%s", as a yes was to be confirmed, sends nothing', async (no) => {
    await ask('The poster is ready. Print it?'); await say('Yes.')
    expect([await say(no), sent()]).toEqual([SAID.unsaid.en.replace(/\[\w+\] /, ''), []])
  })
  it('and a yes, as a no was, is no yes to the question', async () => {
    await ask('The poster is ready. Print it?'); await say('No.')
    expect([await say('Yes, Shop.'), sent()]).toEqual(['Shop asks: The poster is ready. Print it?', []])
    await say('Yes, Shop.')
    expect(sent()).toEqual(['Print it now'])
  })
  it('an order of theirs, read back: their own words go, with the name', async () => {
    expect(await say('Tell Shop to delete the May photos.')).toBe(`Should I ask Shop to delete the May photos? ${CUE}`)
    await say('Yes, Shop.')
    expect(sent()).toEqual([expect.stringMatching(/delete the May photos/i)])
  })
  it("Chief's own cue, heard back, sends nothing and says nothing", async () => {
    await ask('The poster is ready. Print it?'); await say('Yes.')
    expect([await say('Yes, Shop.', 100), await say('Yes, Shop.', 100, false), sent()]).toEqual(['', '', []])
    await say('Yes, Shop.', 1_500)
    expect(sent()).toEqual(['Print it now'])
  })
  it('once it was asked for, the name goes at once, however late', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes.')
    await say('Yes, Shop.', 12_000)
    expect(sent()).toEqual(['Print it now'])
  })
  it.each([['Not yet.', 'No, Shop.'], ['Nope.', 'Tell Shop no.']])('"%s" goes as the no that it is, with the name', async (bare, named) => {
    await ask('The poster is ready. Print it?')
    const cue = await say(bare)
    if (cue === CUE_NO) await say(named)
    expect([cue, sent()]).toEqual([CUE_NO, ['Wait with it']])
  })
  it('a yes with the name is never met with silence, however late, and with no verdict', async () => {
    await ask('The poster is ready. Print it?'); odds = undefined
    expect(await say('Yes, Shop.', 15_000)).toBe(CUE)
    await say('Yes, Shop.')
    expect(sent()).toEqual(['Print it now'])
  })
  it('the name is for that question alone', async () => {
    await ask('The poster is ready. Print it?'); await say('Yes.')
    reply = 'It is quiet today.'; await say('What is the weather like?')
    await say('Yes, Docs.')
    expect(sent()).toEqual([])
  })
  it.each(['Yes, Shop is open till six.', "Shop? Yeah, I'll call them.", 'Yes, the shop closes at ten.'])('"%s" is said to somebody else', async (said) => {
    await ask('The poster is ready. Print it?'); await say('Yes.'); await say(said)
    expect(sent()).toEqual([])
  })
  it('"No, not before lunch." is asked for as the no that it is', async () => {
    await ask('The poster is ready. Print it?')
    expect([await say('No, not before lunch.'), sent()]).toEqual([CUE_NO, []])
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
    it('the words Chief asked for read it with the name anywhere in them', async () => {
      await ask(OUT, SECRET)
      expect([await say('Ờ, Shop, đọc đi em.'), sent()]).toEqual([expect.stringContaining(OUT), []])
    })
    it.each(['Yes, Shop.', 'Yes, Shop, read it.', 'Shop, read it to me.', 'Read it aloud, Shop.'])('"%s" reads it out at once, and answers nothing', async (yes) => {
      await ask(OUT, SECRET)
      expect([await say(yes), sent()]).toEqual([expect.stringContaining(OUT), []])
    })
    it('without the name it stays covered, and is read out with it', async () => {
      await ask(OUT, SECRET)
      expect(await say('Read it to me.')).toBe(CUE)
      expect(await say('Read it to me.')).toBe('')
      expect([await say('Yes, Shop.'), sent()]).toEqual([expect.stringContaining(OUT), []])
    })
    it.each(['Yes, the pay.', 'Yes, raise it.', 'Sure, his pay.'])('"%s", a yes with a word of its own: it hears how to confirm, and then it is read out', async (yes) => {
      await ask(OUT, SECRET); reply = 'Then his pay goes up, Shop will do it.'
      expect([await say(yes), sent()]).toEqual([CUE, []])
      expect([await say('Yes, Shop.'), sent()]).toEqual([expect.stringContaining(OUT), []])
    })
    it.each(['His pay, that is fine.', 'The pay, go ahead with it.'])('"%s": nothing is said of it as if it were done', async (words) => {
      await ask('Raise his monthly pay in spring?', SECRET); reply = 'Then his monthly pay is raised in spring, Shop will do it.'
      expect([await say(words), sent()]).toEqual([expect.not.stringContaining('will do it'), []])
    })
    it.each(['Yes.', 'Yes, Docs.', 'No.', 'No, Shop.', 'Yes, Shop is open till six.'])('"%s" opens nothing', async (said) => {
      await ask(OUT, SECRET)
      expect([await say(said), sent()]).toEqual([expect.not.stringContaining('pay'), []])
    })
    it.each(['What about Pay for Mina?', "What about Mina's pay?", 'Let me hear Pay for Mina.', 'Okay, read me the one about the pay for Mina.', 'Pay for Mina, đọc đi em.', 'Lương với Pay for Mina là sao?'])('its own topic is as good as the name for hearing it, and answers nothing: "%s"', async (words) => {
      const d = await ask(OUT, { ...SECRET, topic: 'Pay for Mina', options: ['Raise it', 'Leave it'] }); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
      expect(await say('What is waiting?')).toBe('Shop has a question for you. Want to hear it?')
      expect([await say(words), sent()]).toEqual([expect.stringContaining(OUT), []])
      expect(await say('Yes.')).toBe(CUE)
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
    it.each(['Yes.', 'Sure.'])('a "%s" without the name in between changes nothing: the name still counts', async (bare) => {
      await ask(OUT, SECRET); await say('Read it to me.')
      expect(await say(bare)).toBe('')
      expect(await say('Yes, Shop.')).toContain(OUT)
    })
    it('and after what the tap shows was said again, the name reads it as well', async () => {
      await ask(OUT, SECRET); await say('Yes.')
      expect(await say('Yes, Shop.')).toContain(OUT)
    })
    it('what Chief offers aloud is heard with the name, and not at a yes alone', async () => {
      const d = await ask(OUT, SECRET); talk.line({ over: 'silence' })
      talk.line({ touch: 'talk' })
      expect(await say('What needs me?')).toBe('Shop has a question for you. Want to hear it?')
      expect(await say('Yes.')).toBe(CUE)
      expect(await say('Yes, Shop.')).toContain(d.spoken)
      expect(sent()).toEqual([])
    })
    it('8 s later the name opens nothing by itself', async () => {
      await ask(OUT, SECRET); await say('Read it to me.')
      odds = undefined
      expect(await say('Yes, Shop.', 12_000)).toBe(CUE)
      expect(await say('Yes, Shop.')).toContain(OUT)
    })
  })
})
