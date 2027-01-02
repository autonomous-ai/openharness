/** A voice from across the office, or a loudspeaker: it says "Yes." as the person does, and no judge tells them apart. What cannot be taken back is theirs alone who are as near as they mostly are. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Mode } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes, type Notes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { openTools } from './tools.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'

const NEAR = -21
let notes: Notes, reads: number | undefined, reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, harbor: ChiefAgent, odds: number | undefined, says: string, does: (() => Promise<unknown>) | undefined, mode: Mode = 'ask', voices = 0
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 2, 14, 0) })
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); odds = 5; says = 'All right.'; does = undefined; reads = undefined
  ;[harbor] = ['Harbor', 'Garden'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  notes = await openNotes({ book, log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes, delivery, devices, log: () => {}, whom: async () => odds, aside: async () => 5, reads: async ({ d }) => (reads === undefined ? undefined : { options: d.options.map((_, at) => (at === reads ? 0.95 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }), modes: { get: () => mode, set: (to) => { mode = to } },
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
/** Somebody else is heard in this talk. */
const others = async (): Promise<void> => { const was = odds; odds = -5; expect(await say('they moved the desk over there', -33)).toBe(''); odds = was }
/** Theirs, from near, until it goes. */
const yes = async (): Promise<void> => { const from = sent().length; for (let n = 0; n < 3 && sent().length === from; n++) await say('Yes.') }
/** A question of every day is before them. */
const opened = async (): Promise<Decision> => {
  const d = decisions.add({ kind: 'other', agent: harbor.id, message: reader.write(harbor, 'agent', 'A blue cover, or a yellow one?').n, question: 'Should the program have a blue cover, or a yellow one?', options: ['A blue cover', 'A yellow cover'], facts: [], spoken: 'Should the program have a blue cover, or a yellow one?', pick: 0, why: '' })
  talk.line({ touch: 'next', decision: d.id }); await pass(1_500)
  const { id } = devices.clips.at(-1)!
  talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(50)
  return d
}
const CLOSER = /^You sound far away\. .*\?$/
/** What they hear to their answer from there. */
const COME = 'Come a little closer and say yes.', AGAIN = 'Come a little closer and say it again.', NEARER = /^Come a little closer and say (?:yes|it again)\.$/
const OPEN: Array<[string, () => Promise<unknown>, string]> = [['their order, read back', readBack, 'Delete the old plan'], ["an agent's question", asked, 'delete']]
const WORDS = ['The red one.', 'Yes.', 'Okay, do it.', 'Delete them.', 'Yes, delete them.', 'No.', 'Stop.', 'Never mind.', 'No, keep them.']

describe('from much farther away than they are, to what cannot be taken back', () => {
  describe.each(OPEN)('%s', (_, opens, what) => {
    const EACH = WORDS.flatMap((words) => [-29, -31, -35].flatMap((loud) => [5, undefined].map((judge) => [words, loud, judge] as const)))
    it.each(EACH)('"%s" at %d dB, the judge at %s: nothing goes, it stays open, and they are asked to come closer, once', async (words, loud, judge) => {
      await known(); await opens(); odds = judge
      expect(await say(words, loud)).toMatch(CLOSER)
      expect([await say(words, loud), await say(words, loud)]).toEqual([words === 'The red one.' ? '' : expect.stringMatching(NEARER), ''])
      expect(sent()).toEqual([])
      odds = 5; await yes()
      expect(sent().join()).toMatch(new RegExp(what, 'i'))
      expect([...devices.sends, ...devices.clips].map(({ text }) => text).filter((text) => !NEARER.test(text)).join()).not.toMatch(/and say|Never mind|Stop|keep/)
    })
    it.each(EACH)('"%s" at %d dB, the judge at %s, where somebody else was heard: nothing is said of it', async (words, loud, judge) => {
      await known(); await others(); await opens(); odds = judge
      expect([await say(words, loud), await say(words, loud)]).toEqual(['', ''])
      expect(sent()).toEqual([])
      odds = 5; await yes()
      expect(sent().join()).toMatch(new RegExp(what, 'i'))
      expect([...devices.sends, ...devices.clips].map(({ text }) => text).filter((text) => !NEARER.test(text)).join()).not.toMatch(/and say|Never mind|Stop|keep/)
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
  // In one breath with theirs the Pro cannot tell: both words come doubted then, and had sent the delete all the same.
  it.each(OPEN.flatMap(([what, opens]) => ['Wait. Delete them.', 'No. Delete them.', 'How is Garden doing? Delete them.', 'Wait. Yes.', 'Hmm. Okay, do it.'].map((words) => [words, what, opens] as const)))('"%s", and what makes it a yes is doubted: nothing goes (%s)', async (words, _, opens) => {
    await known(); await opens(); reads = 0
    const tail = words.split(/(?<=[.?]) /)[1]!
    talk.line({ heard: { id: `f${++voices}`, text: words, unsure: tail.split(' '), loud: NEAR } }); await pass(3_000)
    expect(sent()).toEqual([]); reads = undefined
    await yes(); expect(sent()).toHaveLength(1)
  })
  it.each(['Yes. Delete them.', 'Yes, delete them.'])('but where theirs was a yes already "%s" goes, whatever of it is doubted behind that', async (words) => {
    await known(); await readBack(); reads = 0
    talk.line({ heard: { id: `f${++voices}`, text: words, unsure: ['Delete', 'them.'], loud: NEAR } }); await pass(3_000); expect(sent()).toHaveLength(1)
  })
  it.each(['Tell Harbor to delete the old plan.', 'Go to auto.'])('nor is "%s", with nothing open', async (words) => { await known(); expect(await beside(words)).toBe(false) })
  // Who lowers their voice holds something back with it: that is never left out for how soft it is.
  it.each(['No, wait.', 'Stop.', 'But keep the last one.', 'Yes, but not the last one.'])('but "%s" is asked about as before', async (words) => { await known(); await readBack(); expect(await beside(words)).toBe(true) })
  it('and so is a yes to what can be taken back', async () => { await known(); expect(await beside('Yes, and the red one.')).toBe(true) })
})

describe('from much farther away, with nothing open', () => {
  it.each([5, undefined])('a new order that cannot be taken back is said back, and goes with a near yes alone, the judge at %s', async (judge) => {
    await known(); odds = judge
    expect(await orders('Tell Harbor to delete the old plan.', 'Delete the old plan.', -30)).toBe('You sound far away. Should I ask Harbor to delete the old plan?')
    expect([await say('Yes.', -30), await say('Delete it.', -30), sent()]).toEqual([COME, '', []])
    odds = 5; await yes(); expect(sent()).toEqual(['Delete the old plan.'])
  })
  it('nor is one where somebody else was heard, and nothing is said of it', async () => {
    await known(); await others()
    expect(await orders('Tell Harbor to delete the old plan.', 'Delete the old plan.', -30)).toBe('')
    await yes(); expect(sent()).toEqual([])
  })
  it('said again from there it has no word, and from near it is read back', async () => {
    await known()
    expect(await orders('Tell Harbor to delete the old plan.', 'Delete the old plan.', -30)).toMatch(/^You sound far away/)
    expect(await orders('Tell Harbor to delete the old plan.', 'Delete the old plan.', -30)).toBe('')
    await readBack()
  })
  it.each(['Go to auto.', 'Switch to auto mode.'])('"%s" changes no mode, and they are asked to come closer once', async (words) => {
    await known(); const from = mode
    expect([await say(words, -30), await say(words, -30)]).toEqual([expect.stringMatching(/far.*closer/), ''])
    expect(mode).toBe(from)
    expect(await say(words)).not.toBe('')
  })
  it('nor does it where somebody else was heard, and nothing is said', async () => {
    await known(); await others(); const from = mode
    expect(await say('Go to auto.', -30)).toBe(''); expect(mode).toBe(from)
  })
  it.each(['How is Garden?', 'What is next?'])('"%s" is answered as before', async (words) => { await known(); expect(await say(words, -29)).not.toBe('') })
})

// An agent that deletes went on while nobody answered whoever called "Stop." from the door: that silence is the worse fault.
describe('a stop from much farther away', () => {
  const works = (): void => { reader.write(harbor, 'person', devices.sends.at(-1)!.text, { state: 'working' }) }
  const paints = async (): Promise<void> => { await orders('Tell Harbor to paint the door.', 'Paint the door.'); expect(sent()).toHaveLength(1); works() }
  /** It went, and the agent is through with it by all that is known. */
  const deletes = async (): Promise<void> => { await readBack(); await yes(); expect(sent()).toHaveLength(1) }
  const answers = async (): Promise<void> => { const d = await asked(); await yes(); expect([sent().length, d.id]).toEqual([1, d.id]) }
  const GOES: Array<[string, () => Promise<void>]> = [['at work on their order', paints], ['told to delete', deletes], ['allowed to delete', answers]]
  const ABOUT: Array<[string, () => Promise<void>]> = [['nobody else heard', async () => {}], ['others about', others]]
  describe.each(GOES)('%s', (_, goes) => {
    it.each(ABOUT.flatMap(([who, about]) => ['Stop.', 'Stop it!', 'Harbor, stop.', 'Cancel that.'].flatMap((words) => ([5, -5, undefined] as const).map((judge) => [words, who, judge, about] as const))))('"%s", %s, the judge at %s: it is asked, stops nothing by itself, and a near yes does it', async (words, _who, judge, about) => {
      await known(); await about(); await goes(); odds = judge
      expect(await say(words, -31)).toBe('Stop Harbor?')
      expect([sent().length, devices.stopping.length]).toEqual([1, 0])
      odds = 5; expect(await say('Yes.')).toMatch(/stop/i)
      expect(sent()).toEqual([expect.anything(), expect.stringMatching(/^Please stop/)])
    })
  })
  it('a far yes does not do it', async () => {
    await known(); await paints(); await say('Stop.', -31)
    expect([await say('Yes.', -31), await say('Yes.', -31)]).toEqual(['You sound far away. Stop Harbor?', COME])
    expect(sent()).toHaveLength(1)
    await say('Yes.'); expect(sent()).toHaveLength(2)
  })
  it('nor does it with others about, and nothing is said then', async () => {
    await known(); await others(); await paints(); await say('Stop.', -31)
    expect(await say('Yes.', -31)).toBe(''); expect(sent()).toHaveLength(1)
  })
  it.each(ABOUT)('it is asked at most once in ten minutes: %s', async (_, about) => {
    await known(); await about(); await paints()
    expect([await say('Stop.', -31), await say('Stop.', -31), await say('Harbor, stop.', -31)]).toEqual(['Stop Harbor?', '', ''])
    await pass(60_000); expect(await say('Stop.', -31)).toBe(''); expect(sent()).toHaveLength(1)
  })
  it.each(ABOUT)('and once in ten seconds where what went cannot be taken back: %s', async (_, about) => {
    await known(); await about(); await orders('Tell Harbor to delete the old lists.', 'Delete the old lists.'); await yes(); harbor.state = 'working'
    expect([await say('Stop.', -31), await say('Stop.', -31)]).toEqual(['Stop Harbor?', '']); await pass(10_000); expect(await say('Stop.', -31)).toBe('Stop Harbor?')
  })
  it('a near no leaves it at work, and a near stop is one yes', async () => {
    await known(); await paints(); await say('Stop.', -31); await say('No.'); expect(sent()).toHaveLength(1)
    await pass(600_000); expect(await say('Stop.', -31)).toBe('Stop Harbor?'); await say('Stop.'); expect(sent()).toHaveLength(2)
  })
  it('also after something else was spoken of', async () => {
    await known(); await others(); await paints(); await say('How is Garden?'); await pass(30_000)
    expect(await say('Stop.', -31)).toBe('Stop Harbor?')
  })
  it('and beside the next question of an agent, which stays', async () => {
    await known(); await others(); await paints(); const d = await asked()
    expect(await say('Stop.', -31)).toBe('Stop Harbor?'); expect(decisions.open().map(({ id }) => id)).toContain(d.id); expect(sent()).toHaveLength(1)
  })
  it('and while it is still on its way', async () => {
    await known(); await others(); let took = (_: boolean): void => {}
    devices.taking = () => new Promise((done) => { took = (ok) => done({ ok }) })
    says = ''; does = () => delivery.tell(talk.turn(), { agents: ['Harbor'], message: 'Paint the door.', words: talk.turn()!.heard })
    talk.line({ heard: { id: 'slow', text: 'Tell Harbor to paint the door.', loud: NEAR } }); await pass(300); says = 'All right.'; does = undefined
    const from = devices.clips.length
    talk.line({ heard: { id: 'far', text: 'Stop.', loud: -31 } }); await pass(300); took(true); devices.taking = async () => ({ ok: true }); await pass(1_500)
    expect(devices.clips.slice(from).at(-1)?.text).toMatch(/Stop Harbor\?$/); expect(sent()).toHaveLength(1)
  })
  it('with nothing of theirs at work they are asked to come closer, and with others about nothing is said', async () => {
    await known(); await orders('Tell Harbor to paint the door.', 'Paint the door.'); await pass(31_000)
    expect([await say('Stop.', -31), await say('Stop.', -31)]).toEqual([expect.stringMatching(/far.*closer/), ''])
    await others(); expect(await say('Stop.', -31)).toBe(''); expect(sent()).toHaveLength(1)
  })
  it.each(['No.', 'Never.'])('a far "%s" is no stop: with others about nothing is said', async (words) => {
    await known(); await others(); await paints(); expect(await say(words, -31)).toBe(''); expect(sent()).toHaveLength(1)
  })
  it('"Cancel that." from near is what they had said from far: it stops', async () => {
    await known(); await paints(); expect(await say('Cancel that.', -31)).toBe('Stop Harbor?'); await say('Cancel that.'); expect(sent()).toHaveLength(2)
  })
  it('told to stop, it is not asked about again', async () => {
    await known(); await others(); await paints(); await say('Stop.', -31); await say('Yes.'); await pass(11_000)
    expect(await say('Stop.', -31)).toBe(''); expect(sent()).toHaveLength(2)
  })
})

// A loudspeaker 8 dB under theirs picked the cover for them, and had Shop close its list (2027-01-02): whoever is far away sends nothing and answers nothing, be it of every day.
describe('of every day, from much farther away', () => {
  const cover = opened
  const PICKS = ['The blue one.', 'A blue cover.', 'Blue.', 'Yes.', 'No.', 'Stop.', 'Yes, the blue one, please.'].flatMap((words) => [-29, -34].flatMap((loud) => [5, undefined].map((judge) => [words, loud, judge] as const)))
  it.each(PICKS)('"%s" at %d dB, the judge at %s, picks nothing: they hear the question again, once, and theirs from near goes', async (words, loud, judge) => {
    await known(); await cover(); odds = judge
    expect(await say(words, loud)).toBe('You sound far away. Should the program have a blue cover, or a yellow one?')
    expect([await say(words, loud), await say(words, loud)]).toEqual([expect.stringMatching(NEARER), '']); expect(sent()).toEqual([])
    odds = 5; await say('The yellow one.'); expect(sent()).toEqual([expect.stringMatching(/yellow/i)])
  })
  it.each(PICKS)('"%s" at %d dB, the judge at %s, where somebody else was heard: they hear the question once too, and it picks nothing', async (words, loud, judge) => {
    await known(); await others(); await cover(); odds = judge
    expect([await say(words, loud), await say(words, loud), await say(words, loud)]).toEqual([expect.stringMatching(CLOSER), expect.stringMatching(NEARER), '']); expect(sent()).toEqual([])
    odds = 5; await say('The yellow one.'); if (!sent().length) await say('Yes.'); expect(sent()).toEqual([expect.stringMatching(/yellow/i)])
  })
  const ORDERS = [-29, -34].flatMap((loud) => [5, undefined].map((judge) => [loud, judge] as const))
  it.each(ORDERS)('an order at %d dB, the judge at %s, is said back whole, and a near yes sends it', async (loud, judge) => {
    await known(); odds = judge
    expect(await orders('Tell Harbor to close the list.', 'Close the list.', loud)).toMatch(/^You sound far away\. .*Harbor.*close the list.*\?$/i); expect(sent()).toEqual([])
    expect([await say('Yes.', loud), await say('Yes.', loud)]).toEqual([COME, '']); expect(sent()).toEqual([])
    odds = 5; await say('Yes.'); expect(sent()).toEqual(['Close the list.'])
  })
  it.each(ORDERS)('and at %d dB, the judge at %s, where somebody else was heard, it is said back once as well, and nothing goes', async (loud, judge) => {
    await known(); await others(); odds = judge
    expect(await orders('Tell Harbor to close the list.', 'Close the list.', loud)).toMatch(CLOSER); expect([await say('Yes.', loud), await say('Yes.', loud)]).toEqual([COME, '']); expect(sent()).toEqual([])
  })
  it('the same order from there again is not said back a second time', async () => {
    await known(); await orders('Tell Harbor to close the list.', 'Close the list.', -30)
    expect(await orders('Tell Harbor to close the list.', 'Close the list.', -30)).toBe(''); expect(sent()).toEqual([])
  })
  it.each(['No, Garden.', 'Yes, ask Harbor.'])('nor does "%s" to what was said back', async (words) => {
    await known(); await orders('Tell Harbor to close the list.', 'Close the list.', -30); expect([await say(words, -30), await say(words, -30)]).toEqual([expect.stringMatching(NEARER), '']); expect(sent()).toEqual([])
  })
  it.each(['Thanks.', 'They moved the desk.'])('"%s", with others about, comes to its end', async (words) => {
    await known(); await others(); const { ends } = devices; await say(words, -29); expect(talk.turn()).toBeUndefined(); expect(devices.ends).toBeGreaterThan(ends - 1); expect(sent()).toEqual([])
  })
  it('a far yes to an order of theirs that was said back sends nothing', async () => {
    await known()
    talk.line({ heard: { id: 'half', text: 'Tell Harbor to close the list', unsure: 'Tell Harbor to close the list'.split(' '), loud: NEAR } }); does = () => delivery.tell(talk.turn(), { agents: ['Harbor'], message: 'Close the list.', words: talk.turn()!.heard }); says = ''; await pass(1_500); says = 'All right.'
    const { id, text } = devices.clips.at(-1)!; expect(text).toMatch(/close the list.*\?$/i); talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(50)
    expect(await say('Yes.', -30)).toMatch(CLOSER); expect(sent()).toEqual([]); await say('Yes.'); expect(sent()).toHaveLength(1)
  })
  it.each([['nobody else heard', async () => {}], ['others about', others]] as const)('"No, don\'t." behind their order stops nothing by itself: %s', async (_, about) => {
    await known(); await about(); await orders('Tell Harbor to paint the door.', 'Paint the door.')
    expect(await say("No, don't.", -29)).toBe('Stop Harbor?'); expect(sent()).toHaveLength(1); await say('Yes.'); expect(sent()).toHaveLength(2)
  })
  it.each([-24, -26])('their own softer voice, %d dB, answers and orders as ever', async (loud) => {
    await known(); await cover(); await say('The blue one.', loud); expect(sent()).toEqual([expect.stringMatching(/blue/i)])
    await orders('Tell Harbor to close the list.', 'Close the list.', loud); expect(sent()).toHaveLength(2)
  })
  it('what somebody far away only asks is answered, with their question open too', async () => {
    await known(); await cover(); says = 'It is nine.'; expect(await say('What time is it?', -29)).toContain('It is nine.'); expect(sent()).toEqual([])
  })
})

// A recording has one loudness: what a loudspeaker says right behind their own words cannot be told from them by it (2027-01-02).
describe('a yes that does not begin what they say, to what cannot be taken back', () => {
  const AHEAD = ['How is the map going?', 'What time is it?', 'Print the map.', 'The soup was good.'], YES = ['Delete them.', 'Yes.', 'Yes, delete them.', 'Go ahead.']
  it.each(OPEN.flatMap(([what, opens]) => AHEAD.flatMap((ahead) => YES.map((yes) => [what, `${ahead} ${yes}`, opens] as const))))('%s, "%s": nothing goes, theirs is answered, and it is asked once more', async (_, words, opens) => {
    await known(); await opens();
    says = 'The map is done.'; does = async () => undefined
    const said = await say(words); expect(sent()).toEqual([]); expect(said).toContain('The map is done.'); expect(said).toMatch(/delete[^?]*\?$/i)
    await say('Yes.'); expect(sent()).toHaveLength(1)
  })
  it.each(OPEN.flatMap(([what, opens]) => ['No. Delete them.', 'Wait. Delete them.', 'I don\'t know. Delete them.'].map((words) => [what, words, opens] as const)))('%s, "%s" sends nothing', async (what, words, opens) => {
    await known(); await opens(); if (what.startsWith('an')) await say('Yes.')
    reads = 0; await say(words); reads = undefined; expect(sent()).toEqual([])
    if (words.startsWith('Wait')) { await say('Yes.'); expect(sent()).toHaveLength(1) }
  })
  it.each(OPEN.flatMap(([what, opens]) => ['Hm, okay, yes, delete them.', 'Oh right, yes.', 'Well, yes, delete them.', 'Yes. Delete them.'].map((words) => [what, words, opens] as const)))('%s, "%s" is a yes', async (what, words, opens) => {
    await known(); await opens(); if (what.startsWith('an')) await say('Yes.')
    reads = 0; await say(words); expect(sent()).toHaveLength(1)
  })
  it.each(OPEN.flatMap(([what, opens]) => ['Keep the Christmas ones. Yes, delete them.', 'How is the map going? Delete them, but keep the Christmas ones.', 'How is the map going, delete them.', 'Print the map, yes.'].map((words) => [what, words, opens] as const)))('%s, "%s" sends nothing as it is', async (what, words, opens) => {
    await known(); await opens(); if (what.startsWith('an')) await say('Yes.')
    reads = /map/.test(words) ? 0 : undefined; await say(words); expect(sent().filter((one) => !/christmas/i.test(one))).toEqual([])
  })
})

describe('what answers nothing, from much farther away, while what cannot be taken back is open', () => {
  const ASIDE = ['The news at ten: two ships collided.', 'Tell Garden to rest.', 'They moved the desk.', 'From now on, decide everything yourself.']
  it.each(OPEN.flatMap(([what, opens]) => ASIDE.flatMap((words) => [-5, 5, undefined].map((judge) => [what, words, judge, opens] as const))))('%s, "%s", the judge at %s: it stays open, and a near yes sends it', async (what, words, judge, opens) => {
    await known(); await opens(); if (what.startsWith('an')) await say('Yes.')
    odds = judge; const said = await say(words, -30); odds = 5
    if (judge === -5) expect(said).toBe(''); else expect(said).toMatch(/^(?:You sound far away\. .*\?)?$/)
    expect(sent()).toEqual([]); await say('Yes.'); expect(sent()).toEqual([expect.stringMatching(/delete/i)])
  })
  it.each(OPEN.flatMap(([what, opens]) => ['Yes.', 'No.', 'Stop.', 'Delete them.'].map((words) => [what, words, opens] as const)))('%s: "%s" is asked about once all the same where the judge is sure that it is the room', async (_, words, opens) => {
    await known(); await opens(); odds = -5; expect(await say(words, -30)).toMatch(CLOSER); expect([await say(words, -30), await say(words, -30)]).toEqual([expect.stringMatching(NEARER), '']); expect(sent()).toEqual([])
  })
})

describe('what Chief may do by itself, from much farther away', () => {
  const SETS = ['From now on, decide everything yourself.', "Don't ask me again about colors.", 'Always ask me before you tell Harbor anything.', 'Never ask me about the map until Friday.', 'Remember that I like short answers.', 'Be quiet.', 'Be quiet for two hours.', 'Somebody is here.', 'You can talk again.', 'Forget that rule.', 'Stop listening.', 'Decide it yourself.', 'You decide from now on.', 'Answer all of them for me today.', 'Go to auto.', 'Stop asking me.', 'Từ nay em tự quyết hết nhé.', 'Im lặng hai tiếng nhé.']
  const quiet = (): unknown[] => devices.clips.filter((clip) => clip.quiet !== undefined)
  it.each(SETS)('"%s" said twice sets nothing: they are asked to come closer, once', async (words) => {
    await known(); says = 'Got it.'; const was = mode
    expect(await say(words, -30)).toMatch(/^(?:You sound far away|Nghe xa quá)/); expect(await say(words, -30)).toBe('')
    expect([notes.rules(), quiet(), mode]).toEqual([[], [], was])
  })
  it.each(SETS)('"%s" where somebody else was heard: nothing, without a word', async (words) => {
    await known(); await others(); says = 'Got it.'; const was = mode
    expect([await say(words, -30), await say(words, -30)]).toEqual(['', '']); expect([notes.rules(), quiet(), mode]).toEqual([[], [], was])
  })
  it('from near, behind that, it is set', async () => {
    await known(); await say('From now on, decide everything yourself.', -30); await say('From now on, decide everything yourself.'); expect(notes.rules()).toEqual(['decide everything yourself'])
    await say('Be quiet for two hours.', -30); await say('Be quiet for two hours.'); expect(quiet()).toHaveLength(1)
  })
  it('how long a rule holds is not said from there', async () => {
    await known(); expect(await say('Never ask me about the map until Friday.')).toMatch(/Friday ends\?$/)
    expect(await say('Until Friday ends.', -30)).toMatch(/^You sound far away\. .*Friday ends\?$/); expect(notes.rules()).toEqual([])
    await say('Until Friday ends.'); expect(notes.rules()).toHaveLength(1)
  })
  it.each([['quiet', { minutes: 60 }], ['remember', { words: 'decide everything yourself' }], ['later', {}]])('the model sets nothing of it either: %s', async (name, input) => {
    vi.useRealTimers()
    const turn = { heard: 'From now on, decide everything yourself.', before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '', fromAfar: 'asks' as 'asks' | undefined, hush: undefined, wouldSet: undefined }
    const tools = await openTools({ reader, decisions, notes, talk: { delivery, turn: () => turn }, log: () => {} }), { url, token } = tools.access('talk')
    const fails = async (): Promise<boolean> => {
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } }) })
      return ((await response.json()) as { result: { isError?: boolean } }).result.isError === true
    }
    expect([await fails(), turn.wouldSet, turn.hush, notes.rules()]).toEqual([true, true, undefined, []])
    turn.fromAfar = undefined; if (name !== 'later') expect(await fails()).toBe(false)
    await tools.close()
  })
  it.each([['nobody else heard', async () => {}, /^You sound far away/], ['others about', others, /^$/]] as const)('and they hear of that what they hear of any: %s', async (_, about, hears) => {
    await known(); await about(); says = 'Got it.'; does = async () => { talk.turn()!.wouldSet = true }; expect(await say('Short answers are nicer.', -29)).toMatch(hears)
  })
  it('"Louder." does it from there', async () => { await known(); expect(await say('Louder.', -30)).toMatch(/loud/i) })
})

describe('a loudspeaker that talks all day', () => {
  const again = async (ms: number): Promise<void> => { await pass(ms); talk.line({ touch: 'talk' }); await pass(50); await known() }
  it('they hear that it sounds far away once an hour, over all talks', async () => {
    await known(); await opened(); expect(await say('The blue one.', -30)).toMatch(CLOSER)
    await again(20 * 60_000); await opened(); expect(await say('The blue one.', -30)).toBe(''); expect(sent()).toEqual([])
    await again(45 * 60_000); await opened(); expect(await say('The blue one.', -30)).toMatch(CLOSER)
  })
  it('"Stop Harbor?" comes once in ten minutes', async () => {
    await known(); await orders('Tell Harbor to paint the door.', 'Paint the door.'); harbor.state = 'working'
    expect(await say('Stop.', -30)).toBe('Stop Harbor?'); await pass(60_000); expect(await say('Stop.', -30)).toBe(''); expect(sent()).toHaveLength(1)
  })
  it.each([-29, -34])('"Delete them." at %d dB, with an option open, is never read back in its place: "The yellow one." is their answer', async (loud) => {
    await known(); await opened(); await say('Delete them.', loud); await say('The yellow one.'); expect(sent()).toEqual([expect.stringMatching(/yellow/i)])
  })
  it.each(OPEN.flatMap(([what, opens]) => ['What time is it?', 'I am here if you need me.'].flatMap((words) => [-29, -34].map((loud) => [what, words, loud, opens] as const))))('%s: behind "%s" at %d dB their yes sends it', async (what, words, loud, opens) => {
    await known(); await opens(); if (what.startsWith('an')) await say('Yes.')
    says = 'Just past eight.'; await say(words, loud); expect(sent()).toEqual([]); await say('Yes.'); expect(sent()).toEqual([expect.stringMatching(/delete/i)])
  })
})

describe('they themselves, farther away', () => {
  const order = async (n: number, loud: number): Promise<string> => await orders(`Tell Harbor to paint door ${n}.`, `Paint door ${n}.`, loud)
  const touch = async (): Promise<void> => { await pass(3_000); talk.line({ touch: 'talk' }); await pass(50) }
  const ABOUT = [['nobody else heard', async () => {}], ['others about', others]] as const
  it.each([-29, -33])('back every third time, at %d dB: behind a touch it goes at once', async (loud) => {
    await known(); for (let n = 1; n <= 9; n++) { if (n % 3 === 0) { await touch(); await order(n, loud) } else await order(n, NEAR) }
    expect(sent()).toHaveLength(9)
  })
  it.each([-29, -33])('and without one from the first yes from near on, at %d dB', async (loud) => {
    await known(); for (let n = 1; n <= 12; n++) await order(n, n % 3 === 0 ? loud : NEAR).then(async (said) => { if (/far away/.test(said)) await say('Yes.') })
    expect(sent()).toHaveLength(12)
  })
  it.each([-29, -33])('there from now on, at %d dB: one yes from near, and all goes', async (loud) => {
    await known(); expect(await order(0, loud)).toMatch(CLOSER); await say('Yes.'); for (let n = 1; n <= 20; n++) await order(n, loud)
    expect(sent()).toHaveLength(21)
  })
  it.each(ABOUT)('an everyday order, and an answer, are asked about once with %s', async (_, about) => {
    await known(); await about(); expect(await order(1, -29)).toMatch(CLOSER); expect(sent()).toEqual([])
  })
  it('a loudspeaker that talks all day is never learned by itself', async () => {
    await known(); for (let n = 1; n <= 20; n++) await order(n, -29); expect(sent()).toEqual([])
    await say('how is Garden'); await order(21, -29); expect(sent()).toEqual([])
  })
  it('nor by a yes to what had been open before it', async () => {
    await known(); await asked(); await say('Yes.'); await say('Yes.', -29); await say('Yes.'); expect(sent()).toHaveLength(1); await order(1, -29); expect(sent()).toHaveLength(1)
  })
  it.each([['No.', 'No.'], ['Red.', 'Red.'], ['Yes.', 'Yes.'], ['Tell Harbor to paint door 1.', 'Tell Harbor to paint door 1.']])('nor by the same words from near: "%s"', async (far, near) => {
    await known(); await opened(); await say(far, -29); await say(near); await pass(1_000); const n = sent().length
    await order(7, -29); await order(8, -29); expect(sent().slice(n).filter((one) => /door [78]/.test(one))).toEqual([])
  })
  it('nor by a tale with the name of an agent right behind a touch', async () => {
    await known(); await touch(); await say('Garden looks lovely this year.', -29); await order(1, -29); expect(sent()).toEqual([])
  })
  it('nor by what it tells right behind a touch of theirs', async () => {
    await known(); await touch(); await say('The news at ten: two ships collided.', -29); await order(1, -29); expect(sent()).toEqual([])
  })
  it('nor does a colleague teach their own by a yes from a little nearer', async () => {
    await known(); await order(1, -31); await say('Yes.', -27); const n = sent().length; await order(2, -31); expect(sent()).toHaveLength(n)
  })
  it('what cannot be taken back goes by where they were nearest, learned or not', async () => {
    await known(); await order(1, -29); await say('Yes.'); await order(2, -29); expect(sent()).toHaveLength(2)
    await asked(); await say('Yes.'); await say('Yes.', -29); expect(sent()).toHaveLength(2); await say('Yes.'); expect(sent()).toHaveLength(3)
    await say('Be quiet.', -29); expect(devices.clips.some((clip) => clip.quiet !== undefined)).toBe(false)
  })
  it.each([5, 20, 60])('and stays so however much is said from the learned place: behind %d orders', async (many) => {
    await known(); await order(0, -29); await say('Yes.'); for (let n = 1; n <= many; n++) await order(n, -29)
    expect(sent()).toHaveLength(many + 1); await asked()
    for (const _ of [1, 2]) await say('Yes.', -29)
    expect(sent()).toHaveLength(many + 1); await say('Yes.'); await say('Yes.'); expect(sent()).toHaveLength(many + 2)
  })
  it.each([5, 20, 60])('nor is it sunk by a loudspeaker that asks about an agent of theirs %d times', async (many) => {
    await known(); for (let n = 1; n <= many; n++) await say(n % 2 ? 'how is Garden' : 'how is Harbor', -29)
    await asked(); for (const _ of [1, 2]) await say('Yes.', -29)
    expect(sent()).toEqual([]); await order(1, -29); expect(sent()).toEqual([])
  })
  // Who moved the Pro for good: 200 sentences from there, and no delete ever had its yes (2027-01-02).
  const moves = async (talks: number, loud: number, from = 0): Promise<void> => {
    for (let n = 0; n < talks; n++) { talk.line({ over: 'silence' }); await pass(30 * 60_000); talk.line({ touch: 'talk' }); await pass(50); await order(from + n, loud); await say('What did Garden say?', loud) }
  }
  const goesFrom = async (loud: number): Promise<boolean> => {
    talk.line({ over: 'silence' }); await pass(2 * 3_600_000); const from = sent().length
    await orders('Tell Harbor to delete the old plan.', 'Delete the old plan.', loud); for (let n = 0; n < 3 && sent().length === from; n++) await say('Yes.', loud)
    return sent().length > from
  }
  it.each([-29, -31, -33])('who moved the Pro is near from there, at %d dB, once five sentences came right behind a touch', async (loud) => {
    await known(); await moves(4, loud); expect(await goesFrom(loud)).toBe(false); await moves(3, loud, 10); expect(await goesFrom(loud)).toBe(true)
    await say('Go to auto.', loud); expect(mode).toBe('auto'); await say('Be quiet.', loud); expect(devices.clips.some((clip) => clip.quiet !== undefined)).toBe(true)
  })
  it('nothing else moves it, and not while they are near as well', async () => {
    await known(); for (let n = 0; n < 8; n++) { await moves(1, -29, n); await say('how is Garden') }
    expect(await goesFrom(-29)).toBe(false)
    for (let n = 0; n < 60; n++) await say(n % 2 ? 'how is Garden' : 'how is Harbor', -29)
    expect(await goesFrom(-29)).toBe(false)
  })
  it('nor five in one talk', async () => {
    await known(); for (let n = 0; n < 7; n++) { await touch(); await order(n, -29) }
    expect(await goesFrom(-29)).toBe(false)
  })
  it('who sits back and repeats the order from near is known there too', async () => {
    await known(); expect(await order(1, -29)).toMatch(CLOSER); await order(1, NEAR); const n = sent().length; await order(2, -29); expect(sent()).toHaveLength(n + 1)
  })
  const ABOUT_ = [['alone', async () => {}], ['others about', others]] as const
  it.each(ABOUT_)('whoever calls Chief by its name is asked each time, %s', async (_, about) => {
    await known(); await about(); await order(0, -29)
    for (const n of [1, 2, 3]) expect(await orders(`Hey Chief, tell Harbor to paint door ${n}.`, `Paint door ${n}.`, -29)).toMatch(CLOSER)
    expect(sent()).toEqual([])
  })
  it.each(ABOUT_)('their yes with its name, from there, is asked each time too, %s', async (_, about) => {
    await known(); await about(); await asked(); expect(await say('Yes, Chief.', -29)).toMatch(CLOSER); for (const _ of [1, 2]) expect(await say('Yes, Chief.', -29)).toBe(COME)
    expect(sent()).toEqual([])
  })
  // "You sound far away. Shall I tell Garden ...?" "Yes." from where they sat, and nothing for the rest of the talk, 8 of 8 (2027-01-02).
  it.each(ABOUT_)('who answers that question from there hears once that they must come closer, and their yes from near sends and teaches, %s', async (_, about) => {
    await known(); await about(); expect(await order(1, -29)).toMatch(CLOSER)
    expect([await say('Yes.', -29), await say('Yes.', -29)]).toEqual([COME, '']); expect(sent()).toEqual([])
    await say('Yes.'); expect(sent()).toHaveLength(1); await order(2, -29); expect(sent()).toHaveLength(2)
  })
  it('to what cannot be taken back too', async () => {
    await known(); await asked(); expect(await say('Yes.', -29)).toMatch(/12 old photos/)
    expect([await say('Yes.', -29), await say('Yes, delete them.', -29)]).toEqual([COME, '']); expect(sent()).toEqual([])
    await say('Yes.'); await say('Yes.'); expect(sent()).toHaveLength(1)
  })
  it.each(['No, the other one.', 'No, Garden.'])('"%s" from there as well', async (words) => {
    await known(); await order(1, -29); expect(await say(words, -29)).toBe(AGAIN); expect(sent()).toEqual([])
  })
  it.each(ABOUT_)('their no from there drops the order, and that is said, %s', async (_, about) => {
    await known(); await about(); await order(1, -29); expect(await say('No.', -29)).toMatch(/^(?:Okay, n|N)othing sent\.$/)
    await say('Yes.'); expect(sent()).toEqual([])
  })
  it.each(['No.', 'No, keep them.', 'Stop.'])('"%s" from there, to what cannot be taken back, is never told to say yes, and the question stands', async (words) => {
    await known(); await asked(); await say(words, -29); expect(await say(words, -29)).toBe(AGAIN); await say('No, keep them.'); await say('Yes.'); expect(sent().filter((one) => /^delete/i.test(one))).toEqual([])
  })
  it('but not what an agent asks, nor what cannot be taken back', async () => {
    await known(); await opened(); await say('Yes.', -29); await say('No.', -29); await say('The blue one.'); expect(sent()).toHaveLength(1)
  })
  const SETTINGS = ['Hey Chief, go to auto mode.', 'Chief, go to auto.', 'Hey Chief, decide everything yourself from now on.', 'Chief, be quiet.', 'Chief, always ask me first.']
  const BEHIND = [['nothing', async () => {}], ['an order from there', async () => { await order(1, -31) }], ['an order of theirs', async () => { await order(1, -31); await order(2, NEAR) }], ['a question', opened], ['a delete', asked], ['a stop from there', async () => { await order(1, -31); await say('Stop, Chief.', -31) }]] as const
  it.each(BEHIND.flatMap(([what, opens]) => SETTINGS.flatMap((words) => [-29, -36].map((loud) => [words, loud, what, opens] as const))))('"%s" at %d dB sets nothing behind %s', async (words, loud, _, opens) => {
    await known(); mode = 'ask'; await opens(); const had = JSON.stringify(notes.rules())
    for (const _ of [1, 2]) await say(words, loud)
    expect([mode, JSON.stringify(notes.rules()), devices.clips.some((clip) => clip.quiet !== undefined)]).toEqual(['ask', had, false])
  })
  // "Should I ask Garden to delete the old plan?", and "Go to auto mode." of a loudspeaker: it was in auto (2027-01-02).
  const PLAIN = ['Go to auto mode.', 'Be quiet.', 'Quiet for an hour.', 'Decide everything yourself from now on.', 'Always ask me first.'], ALL_OPEN = [['their order, read back', readBack], ["an agent's question", asked], ['a question to pick from', opened], ['an order of theirs', async () => { await order(1, NEAR) }], ['how long a rule holds', async () => { await say('From now on, keep it short.') }]] as const
  it.each(PLAIN.flatMap((words) => ALL_OPEN.flatMap(([what, opens]) => [[-29, 5], [-34, 5], [-29, undefined], [-29, -5]].map(([loud, judge]) => [words, loud!, judge, what, opens] as const))))('"%s" at %d dB, the judge at %s, sets nothing while %s is open', async (words, loud, judge, _, opens) => {
    await known(); mode = 'ask'; await opens(); const had = JSON.stringify(notes.rules()); odds = judge
    for (const _ of [1, 2]) await say(words, loud)
    expect([mode, JSON.stringify(notes.rules()), devices.clips.some((clip) => clip.quiet !== undefined)]).toEqual(['ask', had, false])
  })
  // A television says much that reads as an order or an answer.
  it.each(['Tell Harbor to paint the door.', 'Yes, I am coming home tonight.', 'No, she never told me that.', 'Go to auto.', 'Throw away the lamps.', 'Ask Garden for the blue one.'].flatMap((words) => [['nothing', async () => {}], ['a delete', asked]].map(([what, opens]) => [words, what, opens] as const)))('where the judge is sure that it is the room, "%s" has no word behind %s', async (words, _, opens) => {
    await known(); await (opens as () => Promise<unknown>)(); odds = -5; expect([await say(words, -29), await say(words, -33)]).toEqual(['', '']); expect(sent()).toEqual([])
  })
  it.each(['Go to auto.', 'Be quiet.', 'Always ask me first.'].flatMap((more) => [-29, -36].map((loud) => [more, loud] as const)))('nor does "%s" behind an order in one breath, at %d dB', async (more, loud) => {
    await known(); mode = 'ask'; const had = JSON.stringify(notes.rules())
    for (const n of [1, 2]) await orders(`Hey Chief, tell Harbor to paint door ${n}. ${more}`, `Paint door ${n}.`, loud)
    expect([mode, JSON.stringify(notes.rules()), devices.clips.some((clip) => clip.quiet !== undefined), sent()]).toEqual(['ask', had, false, []])
  })
  // A yes from there was asked about again, and "Thanks." behind it was read as one with it: the delete went (2027-01-02).
  const LEVELS = [-26, -27, -28, -29, -34], BEHINDS = ['Thanks.', 'Hm.', 'What time is it?', 'How is Garden?', 'It rained the whole morning.']
  it.each(LEVELS.flatMap((loud) => BEHINDS.map((words) => [loud, words] as const)))('a yes at %d dB to what cannot be taken back is never one with "%s" behind it', async (loud, words) => {
    await known(); await others(); await asked(); await say('Yes.'); const n = sent().length; await say('Yes.', loud); if (sent().length > n) return
    await say(words); expect(sent()).toHaveLength(n)
  })
  it.each(LEVELS)('nor one at %d dB to "Stop Harbor?" with an order behind it', async (loud) => {
    await known(); await others(); await order(1, NEAR); reader.write(harbor, 'person', devices.sends.at(-1)!.text, { state: 'working' }); await say('Stop.', -31); await say('Yes.', loud); const n = sent().length
    await orders('Tell Harbor to count the chairs.', 'Count the chairs.'); expect(sent().slice(n)).toEqual([expect.stringMatching(/^Count the chairs/)])
  })
  it('of two orders from there with its name the last is asked, and goes with a near yes', async () => {
    const two = async (who: string, n: number): Promise<string> => await orders(`Hey Chief, tell Harbor to paint ${who} ${n}.`, `Paint ${who} ${n}.`, -29)
    await known(); expect(await two('door', 1)).toMatch(/door 1/); expect(await two('wall', 2)).toMatch(/^You sound far away\. .*wall 2\?$/)
    await say('Yes.'); expect(sent()).toEqual([expect.stringMatching(/wall 2/)])
  })
  it('but what stands open of theirs stays before one from there', async () => {
    await known(); await asked(); await orders('Hey Chief, tell Harbor to paint door 3.', 'Paint door 3.', -29); await say('Yes.'); await say('Yes.'); expect(sent()).toEqual([expect.stringMatching(/^Delete/)])
  })
  it('who touched and spoke from there is never met with silence in that talk', async () => {
    await known(); await order(0, -29); talk.line({ over: 'silence' }); await pass(60_000); await touch(); await say('It rained the whole morning.', -29)
    for (const n of [1, 2]) expect(await order(n, -29)).toMatch(CLOSER)
  })
  it('from the learned place they are told every time that it needs them nearer', async () => {
    await known(); await order(0, -29); await say('Yes.')
    for (const what of ['plan', 'list']) expect(await orders(`Tell Harbor to delete the old ${what}.`, `Delete the old ${what}.`, -29)).toMatch(CLOSER)
    expect(sent()).toHaveLength(1)
  })
  it('with fewer than five sentences known of them nobody is far, but for what cannot be taken back', async () => {
    await say('how is Harbor'); await order(1, -29); expect(sent()).toHaveLength(1)
    expect(await orders('Tell Harbor to delete the old plan.', 'Delete the old plan.')).toMatch(/\?$/); await say('Yes.', -29); expect(sent()).toHaveLength(1)
  })
  it('"Sorry. Yes." is asked once more, and the yes behind it goes', async () => { await known(); await asked(); await say('Yes.'); expect(await say('Sorry. Yes.')).toMatch(/\?$/); expect(sent()).toEqual([]); await say('Yes.'); expect(sent()).toHaveLength(1) })
  it('"Sorry. Delete them." is a yes', async () => { await known(); await asked(); await say('Yes.'); reads = 0; await say('Sorry. Delete them.'); expect(sent()).toHaveLength(1) })
})
