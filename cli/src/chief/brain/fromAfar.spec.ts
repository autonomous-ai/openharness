/** A voice from across the office, or a loudspeaker: it says "Yes." as the person does, and no judge tells them apart. What cannot be taken back is theirs alone who are as near as they mostly are. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Mode } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'

const NEAR = -21
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, harbor: ChiefAgent, odds: number | undefined, says: string, does: (() => Promise<unknown>) | undefined, mode: Mode = 'ask', voices = 0
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 2, 14, 0) })
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); odds = 5; says = 'All right.'; does = undefined
  ;[harbor] = ['Harbor', 'Garden'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, whom: async () => odds, aside: async () => 5, modes: { get: () => mode, set: (to) => { mode = to } },
    session: { ask: async (text) => { const doing = does; does = undefined; await doing?.(); return { text: written(says, text), tokens: 1 } }, close: async () => {} },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string, loud: number | undefined = NEAR): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `f${++voices}`, text, ...(loud !== undefined && { loud }) } }); await pass(1_500)
  const said = devices.clips.slice(from).map((one) => one.text.replace(/\[\w+\] ?/g, '')).join(' | ')
  if (said) { const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(50) }
  return said
}
/** What they say so loud, without a loudness where there is none. */
const sayAs = async (text: string, loud: number | undefined): Promise<string> => loud === undefined ? await (async () => { const from = devices.clips.length; talk.line({ heard: { id: `f${++voices}`, text } }); await pass(1_500); return devices.clips.slice(from).map((one) => one.text).join(' | ') })() : await say(text, loud)
const sent = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
/** So loud they mostly are. */
const known = async (loud = NEAR): Promise<void> => { for (const words of ['how is Harbor', 'is Garden done', 'how is Garden', 'what did Harbor say', 'how is Harbor now']) await say(words, loud) }
const orders = async (text: string, message: string, loud: number | undefined = NEAR): Promise<string> => {
  says = ''; does = () => delivery.tell(talk.turn(), { agents: ['Harbor'], message, words: talk.turn()!.heard })
  const said = await sayAs(text, loud); says = 'All right.'; does = undefined
  return said
}
/** An order of theirs is read back. */
const readBack = async (loud: number | undefined = NEAR): Promise<void> => { expect(await orders('Tell Harbor to delete the old plan.', 'Delete the old plan.', loud)).toMatch(/delete the old plan.*\?/i); expect(sent()).toEqual([]) }
/** An agent asks whether it may. */
const asked = async (): Promise<Decision> => {
  const d = decisions.add({ kind: 'delete', agent: harbor.id, message: reader.write(harbor, 'agent', 'Delete the 12 old photos?').n, question: 'Delete the 12 old photos?', options: ['Delete them', 'Keep them'], facts: [], spoken: 'Delete the 12 old photos?', pick: 0, why: '', yes: 0, no: 1 })
  talk.line({ touch: 'next', decision: d.id }); await pass(1_500)
  const { id, text } = devices.clips.at(-1)!
  expect(text).toContain('12 old photos'); talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(50)
  return d
}
const OPEN: Array<[string, () => Promise<unknown>, string]> = [['their order, read back', readBack, 'Delete the old plan'], ["an agent's question", asked, 'delete']]
const WORDS = ['Yes.', 'Okay, do it.', 'Delete them.', 'Yes, delete them.', 'No.', 'Stop.', 'Never mind.', 'No, keep them.']

describe('from much farther away than they are, to what cannot be taken back', () => {
  describe.each(OPEN)('%s', (_, opens, what) => {
    it.each(WORDS.flatMap((words) => [-29, -31, -35].flatMap((loud) => [5, undefined].map((judge) => [words, loud, judge] as const))))('"%s" at %d dB, the judge at %s: nothing goes, nothing is said, and it stays open', async (words, loud, judge) => {
      await known(); await opens(); odds = judge
      expect(await say(words, loud)).toBe('')
      expect(sent()).toEqual([])
      odds = 5
      await say('Yes.')
      // A second yes is asked for what an agent would delete: it was still open.
      if (!sent().length) await say('Yes.')
      expect(sent().join()).toMatch(new RegExp(what, 'i'))
    })
    it('said a second time, with nobody else heard, it is asked once more, and goes only from near', async () => {
      await known(); await opens()
      expect(await say('Yes.', -30)).toBe('')
      expect(await say('Yes.', -30)).toMatch(/far.*\?/i)
      expect(sent()).toEqual([])
      await say('Yes.'); if (!sent().length) await say('Yes.')
      expect(sent()).toHaveLength(1)
    })
    it.each([[-27], [undefined]])('a voice at %s dB is theirs, as before', async (loud) => {
      await known(); await opens()
      await sayAs('Yes.', loud); if (!sent().length) await sayAs('Yes, delete them.', loud)
      expect(sent()).toHaveLength(1)
    })
  })
  it('who ordered it from there answers from there', async () => {
    await known(); await readBack(-26)
    await say('Yes.', -31); if (!sent().length) await say('Yes, delete it.', -31)
    expect(sent()).toHaveLength(1)
  })
  it('and so does who is not known yet', async () => {
    await readBack(-34)
    await say('Yes.', -35); if (!sent().length) await say('Yes, delete it.', -35)
    expect(sent()).toHaveLength(1)
  })
})

describe('softer, behind or before their own words, and the judge takes it for theirs', () => {
  const beside = async (text: string, isBefore?: true): Promise<boolean | undefined> => {
    const id = `f${++voices}`
    talk.line({ perhaps: { id, text: 'Let me think about it.', silentMs: 500, loud: NEAR } }); talk.line({ aside: { id, n: 1, text, ...(isBefore && { isBefore }) } }); await pass(50)
    return devices.asides.find(([one]) => one === id)?.[2]
  }
  it.each(OPEN.flatMap(([, opens]) => ['Yes.', 'Okay, do it.', 'Delete them.', 'Yes, delete them.'].flatMap((words) => ([undefined, true] as const).map((isBefore) => [words, isBefore, opens] as const))))('"%s" is none of theirs to what cannot be taken back (before them: %s)', async (words, isBefore, opens) => {
    await known(); await opens(); expect(await beside(words, isBefore)).toBe(false)
  })
  it.each(['Tell Harbor to delete the old plan.', 'Go to auto.'])('nor is "%s", with nothing open', async (words) => { await known(); expect(await beside(words)).toBe(false) })
  // Who lowers their voice holds something back with it: that is never left out for how soft it is.
  it.each(['No, wait.', 'Stop.', 'But keep the last one.', 'Yes, but not the last one.'])('but "%s" is asked about as before', async (words) => { await known(); await readBack(); expect(await beside(words)).toBe(true) })
  it('and so is a yes to what can be taken back', async () => { await known(); expect(await beside('Yes, and the red one.')).toBe(true) })
})

describe('from much farther away, with nothing open', () => {
  it.each([5, undefined])('a new order that cannot be taken back is not taken up, the judge at %s', async (judge) => {
    await known(); odds = judge
    expect(await orders('Tell Harbor to delete the old plan.', 'Delete the old plan.', -30)).toBe('')
    odds = 5
    expect(await say('Yes.')).not.toMatch(/delete|sent|told/i)
    expect(sent()).toEqual([])
  })
  it('said twice they are asked to come closer, and from there it is read back', async () => {
    await known()
    expect(await orders('Tell Harbor to delete the old plan.', 'Delete the old plan.', -30)).toBe('')
    expect(await orders('Tell Harbor to delete the old plan.', 'Delete the old plan.', -30)).toMatch(/far.*closer/)
    await readBack()
  })
  it.each(['Harbor, stop.', 'Stop.', 'No.', 'Never mind.'])('"%s" stops nothing that has just gone', async (words) => {
    await known(); await orders('Tell Harbor to paint the door.', 'Paint the door.'); expect(sent()).toHaveLength(1)
    reader.write(harbor, 'person', devices.sends.at(-1)!.text, { state: 'working' })
    expect(await say(words, -30)).toBe('')
    expect([sent().length, devices.stopping.length]).toEqual([1, 0])
  })
  it.each(['Go to auto.', 'From now on, decide everything yourself.'])('"%s" changes no mode', async (words) => {
    await known(); const from = mode
    expect(await say(words, -30)).toBe('')
    expect(mode).toBe(from)
    expect(await say(words)).not.toBe('')
  })
  it.each(['How is Garden?', 'What is next?'])('"%s" is answered as before', async (words) => { await known(); expect(await say(words, -29)).not.toBe('') })
})
