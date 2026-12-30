/** In a place with people no word tells whose it is: nothing goes but at their tap, and what cannot be taken back at a tap and a yes (2026-12-30). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { openWaits } from './waits.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'

const MINUTE = 60_000
const READ = 'Should I ask Docs to publish the guide?', TAP = `${READ} Tap me and say yes.`
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, docs: ChiefAgent, clock: number, voices: number, odds: number | undefined
let reply = 'I see.', steps = 0
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[docs] = ['Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  const delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: async (text) => ({ text: written(reply, text), tokens: 1 }), close: async () => {} }, log: () => {}, trace: ({ id }) => id ?? `s${++steps}`, now, whom: async () => odds })
  reply = 'I see.'
  tap()
  for (let n = 0; n < 6; n++) await say('how is Docs')
})
afterEach(async () => { await talk.close(); decisions.stop() })

const say = async (text: string, loud = -20): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  clock += 2_000
  talk.line({ heard: { id: `t${++voices}`, text, loud } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const others = async (...all: string[]): Promise<void> => { odds = -5; for (const one of all) expect(await say(one, -21)).toBe(''); odds = 4 }
const CHAT = ['they moved the desk over there', 'she is back on Thursday']
const over = (ms = 0, how: 'silence' | 'end' = 'end'): void => { talk.line({ over: how }); clock += ms }
const tap = (): void => talk.line({ touch: 'talk' })
const ask = async (question: string, more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: '', isPrivate: false, yes: 0, no: 1, ...more })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
/** Two who said something make it a place with people. */
const people = async (since = 1_000): Promise<void> => { await others(...CHAT); over(since, 'silence') }
const PLAIN = 'Should I ask Docs to use the short title? To send it, tap once.'
/** The read-back was heard to its end, and so long after it they tap. */
const ends = (after: number): void => { over(after) }
const tapped = async (after = 1_500): Promise<void> => { ends(after); const from = devices.clips.length; tap(); if (after >= 500 && after <= 8_000) await devices.until(() => devices.clips.length > from); while (talk.turn()) await new Promise((done) => setImmediate(done)) }
const open_ = (): string[] => decisions.open().map(({ id }) => id)

describe('what Listen reads after Chief sent a message', () => {
  const weigh = async (message: number, ...questions: Decision[]) => {
    const ask = { still: async () => ({ text: JSON.stringify({ is: 'answered', message, option: 0 }), ms: 1 }) }
    const waits = openWaits({ reader, decisions, ask, nameOf: (agent) => agent.name, isLooking: () => false,
      trace: ({ id }) => id ?? 'check', log: () => {}, now, timed: false, signal: new AbortController().signal })
    for (const d of questions) await waits.stillWaits(d.id, 1_000)
    await waits.close()
  }
  const two = async (vi: boolean) => {
    const options = vi ? ['Có', 'Không'] : ['Yes', 'No']
    const first = await ask(vi ? 'Dùng tên ngắn không?' : 'Use the short title?', { options })
    const second = await ask(vi ? 'Chọn bìa xanh không?' : 'Use the blue cover?', { options })
    return [first, second] as const
  }

  it.each([
    ['en', 'voice', 0], ['en', 'voice', 1], ['en', 'tap', 0], ['en', 'tap', 1],
    ['vi', 'voice', 0], ['vi', 'voice', 1], ['vi', 'tap', 0], ['vi', 'tap', 1],
  ] as const)('keeps the other question open after a %s %s answer to question %i', async (lang, by, which) => {
    if (by === 'tap') await people()
    const both = await two(lang === 'vi')
    const d = both[which], other = both[1 - which]!
    const answer = async (one: Decision, count: number) => {
      const from = devices.clips.length
      talk.line({ touch: 'next', decision: one.id })
      await devices.until(() => devices.clips.length > from)
      await say(lang === 'vi' ? 'Có.' : 'Yes.')
      if (by === 'tap') await tapped()
      expect(devices.sends).toHaveLength(count)
      const text = devices.sends[count - 1]!.text
      expect(text).toContain(one.spoken)
      expect(decisions.get(one.id)?.how).toBe('said')
      return reader.write(docs, 'person', text)
    }
    const line = await answer(d, 1)
    await weigh(line.n, other)
    expect(open_()).toEqual([other.id])
    await answer(other, 2)
    expect(open_()).toEqual([])
  })

  it('an order for neither question settles neither', async () => {
    const both = await two(false)
    over()
    tap()
    await say('Tell Docs to fix the footer.')
    expect(devices.sends).toHaveLength(1)
    const line = reader.write(docs, 'person', devices.sends[0]!.text)
    await weigh(line.n, ...both)
    expect(open_()).toEqual(both.map((d) => d.id))
  })

  it.each([false, true])('one keyboard answer to both still settles both, Vietnamese: %s', async (vi) => {
    const both = await two(vi)
    const line = reader.write(docs, 'person', vi ? 'Dùng tên ngắn và chọn bìa xanh nhé.' : 'Use the short title and the blue cover.')
    await weigh(line.n, ...both)
    expect(both.map((d) => decisions.get(d.id)?.how)).toEqual(['typed', 'typed'])
  })
})

describe('in a place with people a tap is the yes', () => {
  it('their yes is read back whole, and goes at the tap, once', async () => {
    await people(); const d = await ask('Use the short title?')
    expect([await say('Yes.'), sent()]).toEqual(['To send that to Docs, tap once.', []])
    expect(devices.clips.at(-1)!.ends).toBe(true)
    await tapped()
    expect([sent(), decisions.get(d.id)!.call]).toEqual([['Yes'], 0])
    tap(); tap()
    expect(sent()).toEqual(['Yes'])
  })
  it('what is said to that tap answers no voice note', async () => {
    await people(); await ask('Use the short title?'); await say('Yes.'); await tapped()
    expect([devices.clips.at(-1)!.text, devices.clips.at(-1)!.answers]).toEqual([expect.stringMatching(/Sent|Done|have/), undefined])
  })
  it.each([[0, 0], [400, 0], [600, 1], [7_900, 1], [8_100, 0], [60_000, 0]])('%i ms after its last word a tap sends %i', async (after, goes) => {
    await people(); const d = await ask('Use the short title?'); await say('Yes.'); await tapped(after)
    expect([sent().length, open_()]).toEqual([goes, goes ? [] : [d.id]])
  })
  it('one while Chief still says it stops it, and sends nothing', async () => {
    await people(); const d = await ask('Use the short title?'); await say('Yes.')
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } }); talk.line({ touch: 'stop' })
    ends(1_000); tap()
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
  it('quiet cancels a pending tap even if it ends before the tap', async () => {
    await people(); const d = await ask('Use the short title?')
    expect(await say('Yes.')).toMatch(/tap once\.$/)
    ends(1_500)
    talk.line({ pro: true, quiet: true })
    talk.line({ pro: true, quiet: false })
    tap()
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
  it.each(['silence', 'tap', 'lost', 'elsewhere'] as const)('nor does one after a talk that ended by %s', async (how) => {
    await people(); await ask('Use the short title?'); await say('Yes.')
    talk.line({ over: how }); clock += 1_500; tap()
    expect(sent()).toEqual([])
  })
  it('no word sends anything, with the talk still open or after it', async () => {
    await people(); const d = await ask('Use the short title?'); await say('Yes.')
    for (const words of ['Yes.', 'Ừ.', 'Yes, do it.', 'Go ahead.', 'Agreed.']) await say(words)
    over(3_000)
    for (const words of ['Yes.', 'Ừ.', 'Sure, send it.']) await say(words)
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
  it('a question that was settled or has changed since sends nothing', async () => {
    await people(); const d = await ask('Use the short title?'); await say('Yes.'); ends(1_500)
    decisions.better(d.id, { spoken: 'Use the long title?' })
    tap(); while (talk.turn()) await new Promise((done) => setImmediate(done))
    expect(sent()).toEqual([])
  })
  it('an order that names an agent too', async () => {
    await people(); tap()
    expect([await say('Tell Docs to use the short title.'), sent()]).toEqual([PLAIN, []])
    await tapped()
    expect(sent()).toEqual(['Use the short title.'])
  })
  it.each([['Docs needs the winter prices by Monday.', 'Docs needs the winter prices by Monday'], ['It would be nice if Docs had the hours as well.', 'It would be nice if Docs had the hours as well'], ['That line under the picture is crooked.', 'That line under the picture is crooked'], ['That button in Docs is too small.', 'That button in Docs is too small'], ['Bìa sách chói quá.', 'Bìa sách chói quá']])('what the model offers to tell of "%s": a yes only has it read back, and the tap sends it, once', async (words, own) => {
    await people(); tap()
    const isVi = words.startsWith('Bìa'), offer = isVi ? `Bảo Docs ${own} nhé?` : `Should I tell Docs, ‘${own}’?`
    reply = `<offer to="Docs">${own}</offer>`
    const heard = await say(words)
    expect([heard.toLowerCase(), sent()]).toEqual([offer.toLowerCase(), []])
    reply = 'I see.'
    const back = await say(isVi ? 'Ừ.' : 'Yes.')
    expect(back).toMatch(isVi ? /^Nói Docs: bìa / : /^Should I tell Docs: (?:Docs needs|it would|that line|that button) /)
    expect([back, sent()]).toEqual([expect.stringMatching(isVi ? /Muốn gửi thì chạm một lần\.$/u : /To send it, tap once\.$/), []])
    await tapped()
    tap(); tap()
    expect(sent()).toEqual([own])
  })
  it('what the model offers and cannot be taken back takes a tap and a yes there', async () => {
    await people(); tap()
    reply = '<offer to="Docs">Delete the old branch.</offer>'
    expect(await say('what could be better')).toBe('Should I tell Docs to delete the old branch?')
    reply = 'I see.'
    expect([await say('Yes.'), sent()]).toEqual(['Should I ask Docs to delete the old branch? Tap me and say yes.', []])
    ends(1_500); tap()
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toEqual(['Delete the old branch.'])
  })
  it('a loose "Shall I pass that on to Docs?": they hear their own words, and the tap sends them', async () => {
    await people(); tap()
    reply = '[curious] Shall I pass that on to Docs?'
    await say('The back page looks too pale.')
    reply = 'I see.'
    expect([await say('Yes.'), sent()]).toEqual(['Should I tell Docs: the back page looks too pale? To send it, tap once.', []])
    await tapped()
    expect(sent()).toEqual(['The back page looks too pale.'])
  })
  it('a yes in the other language: what is Vietnamese is read back in Vietnamese', async () => {
    await people(); tap()
    reply = '<offer to="Docs">Bìa sách chói quá</offer>'
    await say('Bìa sách chói quá.')
    reply = 'I see.'
    expect([await say('Yes.'), sent()]).toEqual(['Nói Docs: bìa sách chói quá, đúng không? Muốn gửi thì chạm một lần.', []])
    await tapped()
    expect(sent()).toEqual(['Bìa sách chói quá'])
  })
  it('a colleague\'s words in it are heard before the tap', async () => {
    await people(); await ask('Use the short title?')
    expect(await say('Yes, but only until six.')).toMatch(/until six.*To send it, tap once\.$/)
    expect(sent()).toEqual([])
  })
  it.each(['Ask me tomorrow at nine.', 'Later.', 'Let me think about it.'])('an order goes, though the question before it was put off: "%s"', async (words) => {
    await people(); await ask('Print the menu?', { options: ['Yes, print it', 'No, wait'] }); await say(words)
    expect(await say('Tell Docs to use the short title.')).toMatch(/tap once\.$/)
    await tapped()
    expect(sent()).toEqual(['Use the short title.'])
  })
  it.each(['Then let it wait.', 'No, then let it wait.'])('and an answer that says more than its option: "%s"', async (words) => {
    await people(); await ask('The menu is ready. Order it?', { options: ['Take it now', 'Wait with it'] }); await say('what does it cost')
    expect(await say(words)).toMatch(/tap once\.$/)
    await tapped()
    expect(sent()).toHaveLength(1)
  })
  it.each([['No, wait with it.', 'no, wait with it'], ['The long title.', 'the long title'], ['No, the long one.', 'the long title, the long one']])('"%s" is read back as that, and never as the yes with something behind it', async (words, goes) => {
    await people(); await ask('Draft 10 has two titles. Use the short title?', { options: ['The short title', 'The long title'] })
    expect(await say(words)).toBe(`To "Draft 10 has two titles. Use the short title?" should I tell Docs: ${goes}? To send it, tap once.`)
    await tapped()
    expect(sent()).toHaveLength(1)
  })
  it('a no is no yes: it takes a tap as well, or waits', async () => {
    await people(); const d = await ask('Use the short title?'); await say('No.')
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
  it('in Vietnamese', async () => {
    await people(); await ask('Dùng tên ngắn không?', { options: ['Có', 'Không'] })
    expect(await say('Có.')).toBe('Muốn gửi cho Docs thì chạm một lần.')
    await tapped()
    expect(sent()).toEqual(['Có'])
  })
})

describe('what others say there is not read back all day', () => {
  it('nothing is, of a yes from much farther away than theirs; said once more it is', async () => {
    await people(); const d = await ask('Use the short title?')
    expect([await say('Yes.', -34), sent(), open_()]).toEqual(['', [], [d.id]])
    expect(await say('Yes.', -34)).toMatch(/tap once\.$/)
  })
  it('nor of what the judge gives to somebody else, though code sees an answer in it', async () => {
    await people(); await ask('Use the short title?'); await say('what does it cost'); await others('did you find it'); odds = -1
    expect(await say('Yes.')).toBe('')
    odds = 4
    expect(await say('Yes.')).toMatch(/tap once\.$/)
  })
  it('with no verdict it is once, and after that only what they have tapped for', async () => {
    await people(); await ask('Use the short title?'); await say('what does it cost'); await others('did you find it'); odds = undefined
    expect(await say('Yes.')).toBe(PLAIN)
    over(9_000)
    expect(await say('Yes, use it.')).toBe('')
    await ask('Use the blue cover?')
    expect(await say('Yes.')).toMatch(/tap once\.$/)
    expect(sent()).toEqual([])
  })
})

describe('a bare yes to what Chief had asked last', () => {
  const SHORT = 'To send that to Docs, tap once.'
  it('is not read back whole: one line, once, and the tap', async () => {
    await people(); await ask('Use the short title?')
    expect(await say('Yes.')).toBe(SHORT)
    expect([await say('Yes.'), await say('Yeah.'), sent()]).toEqual(['', '', []])
    await tapped()
    expect(sent()).toEqual(['Yes'])
  })
  it.each([['a no', 'No.'], ['an option', 'Yes, use it, until six.']])('but %s is read back whole', async (_what, words) => {
    await people(); await ask('Use the short title?')
    expect(await say(words)).toMatch(/^(?:Should I|To ").+tap once\.$/)
  })
  it('and so is a yes where something else waits as well, or was said since', async () => {
    await people(); decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', 'Print the map?').n, question: 'Print the map?', options: ['Yes', 'No'], facts: [], spoken: 'Print the map?', pick: 0, why: '', yes: 0, no: 1 })
    await ask('Use the short title?')
    expect(await say('Yes.')).toBe(PLAIN)
  })
})

describe('what they say between the read-back and the tap', () => {
  const NOES = ['No, wait.', 'No.', 'Wait.', 'Hold on.', 'Never mind.', 'Leave it.', 'Not yet.', 'Cancel that.', 'Which one was that?', 'Không, khoan.', 'Khoan đã.', 'Thôi.', 'Để đó.', 'Từ từ đã.', 'Đừng gửi.', 'Cái nào vậy?']
  /** Said as the talk closed: it comes behind the end of it. */
  const comes = async (text: string): Promise<void> => { clock += 500; talk.line({ heard: { id: `t${++voices}`, text, loud: -20, ms: 400 } }); await new Promise((done) => setImmediate(done)); while (talk.turn()) await new Promise((done) => setImmediate(done)) }
  const taps = async (): Promise<string> => { clock += 1_000; const from = devices.clips.length; tap(); for (let n = 0; n < 20; n++) await new Promise((done) => setImmediate(done)); while (talk.turn()) await new Promise((done) => setImmediate(done)); return devices.clips.slice(from).map(({ text }) => text).join(' ') }
  it.each(NOES)('"%s" drops it, whoever the judge gives it to: the tap opens a talk', async (words) => {
    for (const whose of [4, -5, undefined]) {
      await people(); await ask('Use the short title?'); await say('Yes.'); over(300)
      odds = whose
      await comes(words)
      odds = 4
      expect([await taps(), sent()]).toEqual(['', []])
      over(60_000, 'silence')
    }
  })
  it.each([[undefined], [-0.5], [1]])('and so does what nobody can place: %s', async (whose) => {
    await people(); await ask('Use the short title?'); await say('Yes.'); over(300)
    odds = whose
    await comes('that would be the one from last week')
    expect([await taps(), sent()]).toEqual(['', []])
  })
  it('words that are still on their way at the tap do too', async () => {
    await people(); await ask('Use the short title?'); await say('Yes.')
    talk.line({ speaking: true }); over(300)
    expect([await taps(), sent()]).toEqual(['', []])
  })
  it('a sound that comes to nothing does not', async () => {
    await people(); await ask('Use the short title?'); await say('Yes.')
    talk.line({ speaking: true }); over(300); talk.line({ speaking: false })
    await taps()
    expect(sent()).toEqual(['Yes'])
  })
  it.each([['a colleague to a colleague', 'he left the keys at the front desk', -5], ['their yes, said as well', 'Yes.', 4]])('nor does %s', async (_what, words, whose) => {
    await people(); await ask('Use the short title?'); await say('Yes.'); over(300)
    odds = whose
    await comes(words)
    odds = 4
    await taps()
    expect(sent()).toEqual(['Yes'])
  })
  it('a yes after that is read back again', async () => {
    await people(); const d = await ask('Use the short title?'); await say('Yes.'); over(300); await comes('Hold on.')
    await taps()
    talk.line({ touch: 'next', decision: d.id }); await new Promise((done) => setImmediate(done))
    expect(await say('Yes.')).toMatch(/tap once\.$/)
    await tapped()
    expect(sent()).toEqual(['Yes'])
  })
})

describe('what is said to a tap', () => {
  const heardOf = (from: number) => devices.clips.slice(from).map(({ text, taps, ends, answers }) => ({ text, taps, ends, answers }))
  it('is one sentence, said at once, and the talk is over with it', async () => {
    await people(); await ask('Use the short title?'); await say('Yes.'); const from = devices.clips.length
    await tapped()
    expect(heardOf(from)).toEqual([{ text: expect.stringMatching(/^Sent/), taps: true, ends: true, answers: undefined }])
  })
  it('what else waits is not brought behind it', async () => {
    await people(); await ask('Use the blue cover?'); await ask('Use the short title?'); await say('Yes.'); const from = devices.clips.length
    await tapped()
    expect(heardOf(from)).toEqual([{ text: expect.stringMatching(/^Sent[^?]*$/), taps: true, ends: true, answers: undefined }])
  })
  it('and that nothing went is said so too', async () => {
    await people(); await ask('Use the short title?'); await say('Yes.'); const from = devices.clips.length
    await tapped(9_000); await devices.until(() => devices.clips.length > from)
    expect(heardOf(from)).toEqual([{ text: "I couldn't send that to Docs.", taps: true, ends: true, answers: undefined }])
  })
})

describe('what Chief says between the read-back and the tap', () => {
  it('drops what waits', async () => {
    await people(); await ask('Use the short title?'); await say('Yes.'); over(300)
    const from = devices.clips.length, shop = reader.agents().find(({ name }) => name === 'Shop')!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
    decisions.add({ kind: 'delete', agent: shop.id, message: reader.write(shop, 'agent', 'Delete the old photos?').n, question: 'Delete the old photos?', options: ['Yes', 'No'], facts: [], spoken: 'Delete the old photos?', pick: 0, why: '', yes: 0, no: 1, due: new Date(clock + 6_000).toISOString() })
    talk.changed()
    for (let n = 0; n < 50 && devices.clips.length === from; n++) { clock += 100; await vi.advanceTimersByTimeAsync(100) }
    vi.useRealTimers()
    expect(devices.clips.slice(from).map(({ text }) => text)).toEqual([expect.stringMatching(/^Shop\b/)])
    clock += 1_000; tap()
    for (let n = 0; n < 20; n++) await new Promise((done) => setImmediate(done))
    expect(sent()).toEqual([])
  })
})

describe('a tap is never met with silence', () => {
  it.each([[100], [9_000], [20_000]])('one %i ms after it says that nothing went', async (after) => {
    await people(); await ask('Use the short title?'); await say('Yes.'); ends(after)
    const from = devices.clips.length
    tap(); await devices.until(() => devices.clips.length > from)
    expect([devices.clips.at(-1)!.text, sent()]).toEqual(["I couldn't send that to Docs.", []])
  })
  it('nor one to a question that is closed since', async () => {
    await people(); const d = await ask('Use the short title?'); await say('Yes.'); ends(1_500); decisions.close(d.id, 'moved_on', {}, 'its agent went on')
    const from = devices.clips.length
    tap(); await devices.until(() => devices.clips.length > from)
    expect([devices.clips.at(-1)!.text, sent()]).toEqual(["I couldn't send that to Docs.", []])
  })
  it('nor one whose words its agent did not take', async () => {
    await people(); await ask('Use the short title?'); await say('Yes.')
    devices.send = async () => ({ ok: false })
    await tapped()
    expect(devices.clips.some(({ text }) => text.startsWith("I couldn't send that to Docs."))).toBe(true)
  })
  it('a minute later it opens a talk, as ever', async () => {
    await people(); await ask('Use the short title?'); await say('Yes.'); ends(60_000)
    const from = devices.clips.length
    tap(); await new Promise((done) => setTimeout(done, 50))
    expect(devices.clips.length).toBe(from)
  })
  it('a yes that comes too late for what needs one says so too', async () => {
    await people(); const d = await ask('Publish the guide?'); await say('Yes.'); ends(1_500); tap(); clock += 9_000
    expect([await say('Yes.'), sent(), open_()]).toEqual(["I couldn't send that to Docs.", [], [d.id]])
  })
})

describe('what cannot be taken back needs the tap and a yes there', () => {
  it.each(['Be quiet for an hour.', 'I have a client here.', 'Be quiet.'])('"%s" cancels a pending tap before any Pro says it is quiet', async (words) => {
    await people(); const d = await ask('Use the short title?')
    expect(await say('Yes.')).toMatch(/tap once\.$/)
    await say(words)
    ends(1_500); tap()
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
  it('what was not read back aloud, as it is quiet, takes no tap', async () => {
    await people(); const d = await ask('Publish the offer?', { options: ['Yes, publish it and pay the 4,500 dollars', 'No'], yes: 0, no: 1 })
    talk.line({ pro: true, quiet: true })
    talk.line({ touch: 'next', decision: d.id }); await new Promise((done) => setTimeout(done, 20)); while (talk.turn()) await new Promise((done) => setImmediate(done))
    expect(await say('Yes.')).toContain('on screen')
    ends(1_500); tap()
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    // Their yes is to nothing they heard.
    await say('Yes.')
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
  it('quiet between the tap and the yes cancels the read-back', async () => {
    await people(); const d = await ask('Publish the guide?')
    expect(await say('Yes.')).toBe(TAP)
    ends(1_500); tap()
    talk.line({ pro: true, quiet: true })
    talk.line({ pro: true, quiet: false })
    await say('Yes.')
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
  it('is read back once; the tap alone sends nothing, and a yes to it does', async () => {
    await people(); const d = await ask('Publish the guide?')
    expect(await say('Yes.')).toBe(TAP)
    ends(1_500); tap()
    expect(sent()).toEqual([])
    expect(await say('Yes.')).toMatch(/Sent|Done|have/)
    expect([sent(), decisions.get(d.id)!.call]).toEqual([['Yes'], 0])
  })
  it('one after somebody else has spoken since the tap is none', async () => {
    await people(); await ask('Publish the guide?'); await say('Yes.'); ends(1_500); tap()
    odds = -9; await say('the kettle is on over there', -21); odds = 4
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('a change is read back again and needs its own tap', async () => {
    await people(); await ask('Publish the guide?'); await say('Yes.'); ends(1_500); tap()
    expect(await say('Yes, but without the video.')).toBe('Should I ask Docs to publish the guide, but without the video? Tap me and say yes.')
    ends(1_500); tap(); await say('Yes.')
    expect(sent()).toEqual(['Yes, but without the video'])
  })
  it('what comes of it is said before the tap is asked for', async () => {
    await people(); await ask('Publish the guide?', { comes: { option: 0, said: 'Anyone can read it then.' } })
    expect(await say('Yes.')).toBe('Should I ask Docs to publish the guide? Anyone can read it then. Tap me and say yes.')
  })
  it('in Vietnamese', async () => {
    await people(); await ask('Đăng thực đơn mùa đông tối nay không?', { options: ['Có', 'Không'] })
    expect(await say('Có.')).toBe('Bảo Docs đăng thực đơn mùa đông tối nay, đúng không? Chạm vào Chief rồi nói ừ nhé.')
    ends(1_500); tap(); await say('Ừ.')
    expect(sent()).toEqual(['Có'])
  })
})

describe('what is no such place', () => {
  it('alone nothing changes', async () => {
    await ask('Use the short title?'); await say('Yes.')
    expect(sent()).toEqual(['Yes'])
  })
  it.each([['their own “Okay.” and “Good.”', ['Okay.', 'Good.', 'Thanks.']], ['one sentence', ['that was too loud']]] as const)('%s makes none', async (_what, words) => {
    odds = -9; for (const one of words) await say(one, -21); odds = 4; over(1_000, 'silence')
    await ask('Use the short title?'); await say('Yes.')
    expect(sent().length + devices.clips.filter(({ text }) => /Tap me|tap once/.test(text)).length).toBe(1)
    expect(devices.clips.some(({ text }) => /Tap me|tap once/.test(text))).toBe(false)
  })
  it.each([[6, true], [8, false]])('%i days later: %s', async (days, isStill) => {
    await people(days * 24 * 60 * MINUTE); await ask('Use the short title?'); await say('Yes.')
    expect(sent().length).toBe(isStill ? 0 : 1)
  })
  it('Chief itself, heard back, is nobody', async () => {
    reply = 'The guide has three new pages and a map.'
    tap(); expect(await say('how is Docs')).toBe(reply)
    odds = -12; for (let n = 0; n < 3; n++) await say(reply)
    odds = 4; over(1_000, 'silence')
    await ask('Use the short title?'); await say('Yes.')
    expect(devices.clips.some(({ text }) => /Tap me|tap once/.test(text))).toBe(false)
  })
})

describe('"Can you hear me?" while what was read back waits for their tap', () => {
  it('is answered, and it is read back again: one tap sends it', async () => {
    await people()
    tap()
    expect(await say('Tell Docs to use the short title.')).toBe(PLAIN)
    expect([await say('Can you hear me?', -21), sent()]).toEqual([`I can hear you. ${PLAIN}`, []])
    await tapped()
    expect(sent()).toEqual(['Use the short title.'])
  })
  it('and what cannot be taken back wants the tap and the yes as before', async () => {
    await people()
    tap()
    expect(await say('Tell Docs to publish the guide.')).toMatch(/Tap me and say yes\.$/)
    expect(await say('Can you hear me?', -21)).toMatch(/^I can hear you\. .*Tap me and say yes\.$/)
    ends(1_500); tap()
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toEqual(['Publish the guide.'])
  })
  it('while it is quiet nothing is read back with it, and no tap sends what they did not hear', async () => {
    await people()
    talk.line({ pro: true, quiet: true })
    tap()
    await say('Tell Docs to raise the salary of Anna to 60000 euros.')
    expect(await say('Can you hear me?', -21)).toBe('I can hear you.')
    ends(1_500); tap()
    for (let n = 0; n < 5; n++) await new Promise((done) => setImmediate(done))
    expect(sent()).toEqual([])
  })
  it('and what comes of it is said again', async () => {
    await people()
    const d = await ask('Open the guide to all?', { comes: { option: 0, said: 'Anyone can read it then.' } } as Partial<Decision>)
    const first = await say('Yes.')
    expect(first).toContain('Anyone can read it then.')
    expect(await say('Can you hear me?', -21)).toBe(`I can hear you. ${first}`)
    expect([sent(), open_()]).toEqual([[], [d.id]])
  })
  it('nor does a yes, with nobody else about', async () => {
    talk.line({ pro: true, quiet: true })
    tap()
    await say('Tell Docs to publish the guide.')
    expect(await say('Can you hear me?')).toBe('I can hear you.')
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('and there too what comes of it is said again, and the yes sends it', async () => {
    await ask('Open the guide to all?', { comes: { option: 0, said: 'Anyone can read it then.' } } as Partial<Decision>)
    const first = await say('Yes.')
    expect([first, sent()]).toEqual([expect.stringContaining('Anyone can read it then.'), []])
    expect(await say('Can you hear me?')).toBe(`I can hear you. ${first}`)
    await say('Yes.')
    expect([sent().length, open_()]).toEqual([1, []])
  })
})

describe('what is not for aloud, where it is quiet and others are about', () => {
  beforeEach(async () => { talk.line({ pro: true, quiet: true }); await people(); tap() })
  it.each([
    ['The page still has the old price.', 'Should I tell Docs, ‘the page still has the old price’?', 'Yes.'], ['Trang sách còn giá cũ.', 'Bảo Docs trang sách còn giá cũ nhé?', 'Ừ.'],
  ])('is read back for their tap where they said it themselves a moment ago: "%s"', async (words, asks, yes) => {
    reply = `<say></say><offer to="Docs">${words}</offer>`
    expect(await say(words)).toBe(asks)
    expect((await say(yes)).toLowerCase()).toContain(words.toLowerCase().slice(0, -1))
    expect(devices.sends).toEqual([])
    await tapped()
    expect(sent()).toEqual([words])
  })
  it('and an order of theirs is', async () => {
    expect(await say('Tell Docs to change the old price.')).toMatch(/change the old price.*tap once/)
    await tapped()
    expect(devices.sends).toHaveLength(1)
  })
  it('and what they did not say is not: it stays on the screen, and no tap sends it', async () => {
    await ask('Pay the 900 dollars to Anna?', { isPrivate: true })
    expect(await say('Yes.')).toContain('on screen')
    ends(1_500); tap(); await say('she is back on Thursday')
    expect(devices.sends).toEqual([])
  })
  it('and once they wanted it read out, it goes as anything does: read back, and then their tap and a yes', async () => {
    await ask('Pay the 900 dollars to Anna?', { isPrivate: true })
    expect(await say('Read it to me.')).toBe('Pay the 900 dollars to Anna?')
    expect(await say('Yes.')).toMatch(/900 dollars to Anna.*Tap me and say yes/)
    expect(devices.sends).toEqual([])
    ends(1_500); tap(); await say('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
})
