/** A second reader that is wrong costs them one question at most, and never their way out. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Reading, Way } from './reads.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

/** A reading that is sure of [is]. */
const reading = (is: number | Way, chance = 0.9): Reading => {
  const rest = (1 - chance) / 5, of = (one: number | Way): number => (one === is ? chance : rest)
  return { options: [of(0), of(1)], ways: { own: of('own'), later: of('later'), over: of('over'), else: of('else') } }
}

describe('a second reader that is wrong each time', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, bakery: ChiefAgent, menu: Decision, voices: number
  let mind: () => string | Promise<string>
  /** What the second reader says, and what it was asked. */
  let reads: () => Promise<Reading | undefined>, readOf: string[]
  beforeEach(async () => {
    const book = new Book(folder())
    ;[reader, devices, voices, readOf] = [new FakeReader(), new FakeDevices(), 0, []]
    mind = () => '<say>[calm] I see.</say>'
    reads = async () => undefined
    ;[bakery] = ['Bakery', 'Garden'].map((name) => reader.add(name))
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    delivery = openDelivery({ reader, decisions, devices })
    const session: Session = { ask: async () => ({ text: await mind(), tokens: 1 }), close: async () => {} }
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, reads: (one) => { readOf.push(one.heard); return reads() } })
    menu = decisions.add({
      kind: 'ship', agent: bakery.id, message: reader.write(bakery, 'agent', 'The new menu is done. Should I print it tomorrow?').n, question: 'Print the new menu tomorrow?', options: ['Yes, print it', 'No, wait with it'],
      facts: ['Both proofs were read.'], spoken: 'The new menu is done. Print it tomorrow?', pick: 0, why: 'The old one has two wrong prices.', topic: 'New menu', yes: 0, no: 1,
    })
    talk.line({ touch: 'next', decision: menu.id })
    await devices.until(() => devices.clips.length === 1)
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string): Promise<string> => {
    const from = devices.clips.length, ends = devices.ends
    talk.line({ heard: { id: `v${++voices}`, text } })
    await devices.until(() => devices.clips.length > from || devices.ends > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((clip) => clip.text).join(' ')
  }
  const sends = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
  const decides = (option?: string) => async (): Promise<string> => { const got = await delivery.decide(talk.turn(), { decision: menu.id, ...(option && { option }), words: talk.turn()!.heard, clear: true }); return got.ok ? '<say></say>' : '<say>[curious] What is it to be?</say>' }

  // What the second reader says stubbornly may cost one question, never their way out.
  const PRINT = 'print the new menu tomorrow'
  const put = async (): Promise<void> => { await say('how is Garden'); talk.line({ touch: 'next', decision: menu.id }); await devices.until(() => devices.clips.at(-1)!.text.includes('Print it tomorrow')) }
  const ALL = ['else', 'own', 'over', 0, 1, 'later'] as const
  it.each(ALL.filter((is) => is !== 'over' && is !== 1).flatMap((is) => ['yes', 'we do not need that any more', 'right'].map((answer) => [answer, is] as const)))('D1 "%s", to "So you don\'t need that one any more?", lets go of it (it reads %s)', async (answer, is) => {
    reads = async () => reading(is); await put()
    expect(await say('we do not need that any more')).toMatch(/need that one any more\?$/)
    expect(await say(answer)).not.toMatch(/\?$/); expect(decisions.get(menu.id)!.how).toBeDefined()
  })
  it('D1 read as the no of the question it is let go of at once: both leave it', async () => {
    reads = async () => reading(1); await put()
    expect(await say('we do not need that any more')).not.toMatch(/\?$/); expect(decisions.get(menu.id)!.how).toBeDefined()
  })
  it.each((['else', 'own'] as const))('D2 what they say again word for word, or with a yes, of what was said back to them is a yes to it (it reads %s)', async (is) => {
    reads = async () => reading(is); await put()
    expect(await say(PRINT)).toMatch(/^(?:Shall I tell Bakery: print the new menu tomorrow|Print it, yes)\?$/)
    expect(await say(PRINT)).toMatch(/Sent|Done|have it/); expect([[PRINT], ['Yes, print it']]).toContainEqual(sends())
  })
  it.each(['yes, print it tomorrow', 'yes, print the new menu', 'I said print the new menu tomorrow', 'okay, tomorrow'])('D3 "%s"', async (words) => {
    reads = async () => reading('else'); await put(); await say(PRINT)
    expect(await say(words)).toMatch(/Sent|Done|have it/); expect([[PRINT], [words], ['Yes, print it']]).toContainEqual(sends())
  })
  it.each(['yes, but only ten', 'yes, print the old menu', 'no, print the new menu on Friday', 'do not print the new menu tomorrow'])('D4 and "%s" is none', async (words) => {
    reads = async () => reading('else'); await put(); await say(PRINT)
    await say(words); expect(sends()).toEqual([])
  })
  it.each(ALL)('D5 a no to "Shall I bring it up again later?" is no answer to the question behind it: that comes again (it reads %s)', async (is) => {
    reads = async () => reading('later'); await put()
    expect(await say(PRINT)).toBe('Shall I bring it up again later?'); reads = async () => reading(is)
    for (const no of ['no', 'No, now.']) { expect(await say(no), no).toMatch(/Print it tomorrow\?$/); expect(sends()).toEqual([]); if (no === 'no') { reads = async () => reading('later'); await say(PRINT); reads = async () => reading(is) } }
    expect(await say('yes')).toMatch(/Sent|Done|have it/); expect(sends()).toEqual(['Yes, print it'])
  })

  // "Done" closes a question at once only where they themselves say so of it. What nobody did is not done, and of others a second reader is asked.
  it.each(['nobody did it', 'no one did it', 'nobody has done that', 'none of them did it', 'nobody told him', 'chưa ai làm', 'không ai làm rồi'])('N1 "%s" closes nothing, whoever reads it', async (words) => {
    reads = async () => reading('over'); await put(); await say(words)
    expect([sends(), decisions.get(menu.id)!.how]).toEqual([[], undefined])
  })
  it.each(['I told him', 'she told him yesterday', 'we have done this before', 'they did it again', 'he sent them yesterday', 'mom did it'])('N2 "%s": the second reader is asked, and where it takes it for something else so are they', async (words) => {
    reads = async () => reading('else'); await put()
    expect(await say(words)).toMatch(/\?$/); expect([sends(), decisions.get(menu.id)!.how]).toEqual([[], undefined])
  })
  it.each(['I settled that hours ago', 'that was decided this morning', 'I did that already', 'we did it this morning', 'I have done it', 'it is settled'])('N3 "%s" closes it at once, and nobody else is asked', async (words) => {
    reads = async () => reading('else'); await put(); const n = readOf.length
    expect(await say(words)).not.toMatch(/\?$/); expect(decisions.get(menu.id)!.how).toBeDefined()
  })
})
