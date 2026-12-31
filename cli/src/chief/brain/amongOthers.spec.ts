/** Where others are about Chief speaks to who calls it, says an agent's name or answers what it asked just now, and to nobody else (forIt in talk.ts). */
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
const CUE = 'To confirm, say “yes, Shop.”', CUE_VI = 'Để xác nhận, nói “ừ, Shop”.'
const POSTER = 'The poster is ready. Print it?', VI = { options: ['In luôn', 'Khoan đã'] }

describe('where others are about', () => {
  beforeEach(people)
  it.each([['Yes.', 'Sure.', 'Yes, Shop.', CUE, POSTER, {}, 'Print it now'], ['Ừ.', 'Được.', 'Ừ, Shop.', CUE_VI, 'Xong tấm áp phích rồi. In luôn nhé?', VI, 'In luôn']])('to "%s" the cue is said once for a question: a "%s" later hears nothing, and "%s" goes at once', async (yes, again, named, cue, question, more, goes) => {
    await ask(question, more)
    expect(await say(yes)).toBe(cue)
    expect([await say(again, 12_000), await say(yes, 15_000), sent()]).toEqual(['', '', []])
    await say(named, 14_000)
    expect(sent()).toEqual([goes])
  })
  it('what they ask of an agent is asked of it only once they say so: it may be a colleague that they ask', async () => {
    reply = '<say>Nobody has said that yet.</say>'
    for (const sure of [0.2, 1.5]) { odds = sure; expect(await say(`How many ${sure < 1 ? 'posters' : 'cards'} does Shop have left?`)).not.toContain("I'm asking"); talk.line({ over: 'silence' }) }
    expect(sent()).toEqual([])
  })
  it('nor is the cue said again after somebody else spoke in between', async () => {
    await ask(POSTER); await say('Yes.')
    odds = -5; expect(await say('the printer is out of paper again')).toBe(''); odds = 4
    expect([await say('Okay.'), sent()]).toEqual(['', []])
    await say('Yes, Shop.')
    expect(sent()).toEqual(['Print it now'])
  })
  it('the question waits on, and has its cue again once it is asked anew', async () => {
    const d = await ask(POSTER); await say('Yes.'); await say('Yes.'); talk.line({ over: 'silence' })
    expect(decisions.open().map(({ id }) => id)).toEqual([d.id])
    const from = devices.clips.length; talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
    expect(await say('Yes.')).toBe(CUE)
  })
  it('and so it has where Chief says the question again', async () => {
    await ask(POSTER); await say('Yes.')
    expect(await say('Can you say that again?')).toContain('Print it?')
    expect(await say('Yes.')).toBe(CUE)
  })
  it.each(['Not the dry stuff.', 'So let us go on with the next one.', 'You know what I mean, and then you do it.', 'Then put it up in the kitchen.', 'Cứ lấy đi.'])('"%s", to a question or to none: nothing is said, and nothing goes', async (words) => {
    odds = 0.6; reply = 'Shall I tell Shop to do that?'
    await ask(POSTER)
    expect(await say(words)).toBe('')
    talk.line({ over: 'silence' }); clock += 120_000; talk.line({ touch: 'talk' }); reply = 'It paints the poster.'; await say('How is Shop?'); reply = 'Shall I tell Shop to do that?'
    expect([await say(words), sent()]).toEqual(['', []])
  })
  it('and what nobody can tell in time is met with silence too', async () => {
    await ask(POSTER); odds = undefined
    expect([await say('Then I am in.'), sent()]).toEqual(['', []])
  })
  // Chief has asked, also where its words end in no question mark (hasAsked in byName.ts, 2026-12-31).
  describe.each([['the judge not sure', 0.01], ['no verdict', undefined]] as const)('Chief has asked something, %s', (_how, is) => {
    it('asked anew, it has its cue again', async () => {
      await ask(POSTER); expect(await say('Yes.')).toBe(CUE)
      odds = 4; expect(await say('Can you say that again?')).toMatch(/Print it\?/); odds = is
      expect([await say('Yes.'), await say('Yes.'), sent()]).toEqual([CUE, '', []])
    })
    it.each(['Yes.', 'Read it to me.'])('"%s" to the invitation to hear a private one is heard, and nothing of it is said without the name', async words => {
      await ask('The pay for Mina is ready. Raise it?', { isPrivate: true } as Partial<Decision>)
      odds = -5; await say('they moved the desk over there'); odds = is
      const from = devices.clips.length
      expect(await say(words)).toBe(CUE); await say('Read it to me.')
      expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).not.toMatch(/Mina|Raise/)
      await say('Yes, Shop.'); expect(devices.clips.at(-1)!.text).toMatch(/Raise it\?/)
    })
  })
  // It was offered the same once more, and never read (2026-12-31).
  it('"Go ahead, read it to me." to that invitation has the cue, and is read with the name', async () => {
    await ask('The pay for Mina is ready. Raise it?', { isPrivate: true } as Partial<Decision>)
    odds = 6
    expect(await say('Go ahead, read it to me.')).toBe(CUE)
    expect(await say('Yes, Shop.')).toMatch(/Raise it\?/)
    expect(sent()).toEqual([])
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
  it('nor does a no with no verdict drop an order of theirs that is read back', async () => {
    await ask(POSTER); await say('On Friday.'); const before = sent().length
    const asked = devices.clips.at(-1)!.text; expect(asked).toMatch(/^Shall I tell Shop/)
    odds = -5; await say('they moved the desk over there'); odds = undefined
    expect([await say('No.'), sent().length]).toEqual(['', before])
    await say('Yes, Shop.')
    expect(sent()).toHaveLength(before + 1)
  })
  it('nor does a yes with no verdict choose one of several', async () => {
    await ask(POSTER); await ask('The label is ready. Print it?'); talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
    odds = 5; expect(await say('What waits for me?')).toMatch(/\?$/)
    odds = -5; await say('they moved the desk over there'); odds = undefined
    expect([await say('Yes.'), sent()]).toEqual(['', []])
  })
  it.each([[-4, []], [0.5, ['Put the big poster in the window.']]])('an order that a colleague says twice goes to nobody unasked, though the model would send it (%s)', async (is, goes) => {
    const words = 'Put the big poster in the window.'
    await say('How is Shop?'); odds = is
    does = async () => { await delivery.tell(talk.turn(), { agents: ['Shop'], message: words, words }) }
    await say(words); await say(words)
    expect(sent()).toEqual(goes)
  })
  it.each([['with no verdict', undefined], ['and the judge against it', -5]])('a yes with the name goes after the cue, long after it, with others in between, %s', async (_how, is) => {
    await ask(POSTER); expect(await say('Yes.')).toBe(CUE)
    odds = -5; await say('they moved the desk over there', 6_000); odds = is
    await say('Yes, Shop.', 9_000)
    expect(sent()).toEqual(['Print it now'])
  })
  it.each([['Yes.', CUE], ['Yes, do it.', CUE], ['Not yet.', CUE.replace('yes,', 'no,')]])('but "%s" to what Chief has just asked has its cue, once, as that sends nothing', async (words, cue) => {
    await ask(POSTER); odds = -5; await say('they moved the desk over there'); odds = undefined
    expect([await say(words), await say(words), sent()]).toEqual([cue, '', []])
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
  it('what the judge had for theirs, only not surely, is answered when it is said again', async () => {
    odds = -1; await say('the printer is out of paper again'); odds = 0.5; reply = 'It paints the poster.'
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
    await ask(POSTER); odds = -1
    expect(await say(words)).toBe('')
    talk.line({ touch: 'talk' })
    expect(await say(words)).not.toBe('')
  })
  it.each(['On Friday.', 'Not before Monday.', 'The first one.'])('"%s", an answer of their own, is said back, and where the judge was in doubt once it is said again', async (words) => {
    await ask(POSTER); odds = 1.2
    expect(await say(words)).not.toBe('')
    talk.line({ over: 'silence' }); await ask('The label is ready. Print it?'); odds = 0.4
    expect(await say(words)).toBe('')
    expect(await say(words)).not.toBe('')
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
  it('the next morning too, after an answer that they had to say again, a bare yes sends nothing', async () => {
    clock += 14 * 3_600_000; await ask(POSTER); odds = -1
    for (let n = 0; n < 2; n++) await say('On Friday.')
    talk.line({ over: 'silence' }); await ask('The label is ready. Print it?'); odds = -4
    expect([await say('Yes.'), sent()]).toEqual([CUE, []])
  })
  // On made-up orders the real judge was against 22 in 100 of their own, and against about half of those said to a colleague (2026-12-31).
  it.each(['Tell Shop to use blue.', 'Ask the shop to use blue.'].flatMap((words) => [4, 0.6, -1, -3, undefined].map((says) => [words, says] as const)))('"%s", an order by name, goes at once whatever the judge says: %s', async (words, says) => {
    await say('How is Docs?'); odds = says
    await say(words)
    expect(sent()).toEqual(['Use blue.'])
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
