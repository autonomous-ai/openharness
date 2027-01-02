/** A no that comes once Chief has said that the order went: the ten seconds are counted from there, as the sending and the sentence had used them up (2027-01-02). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, kite: ChiefAgent, delivery: Delivery, voices = 0, odds = 4, lasts: boolean | undefined = false, gives: { agents: string[]; message: string } | undefined
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
beforeEach(async () => {
  lasts = false; odds = 4; gives = undefined
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0) })
  const dir = folder(); reader = new FakeReader(); devices = new FakeDevices()
  kite = reader.add('Kite'); reader.add('Site')
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  talk = openTalk({ book, reader, decisions, notes, devices, log: () => {}, whom: async () => odds, delivery: (delivery = openDelivery({ reader, decisions, devices, fits: async () => 'so', lasts: async () => lasts })),
    session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => { const turn = talk.turn()!; if (gives) await delivery.tell(turn, { ...gives, words: turn.heard }); return { text: '<say>[calm] MODEL</say>', tokens: 1, run: { out: '', ms: 1 } } }), close: async () => {} } })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' }); await pass(50)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const say = async (text: string, loud = -25): Promise<string> => {
  const n = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text, loud } }); await pass(1_500)
  return devices.clips.slice(n).map((one) => one.text).join(' ')
}
const went = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
/** The order goes, Chief tells it in six seconds, and [gap] later the microphone has heard nothing yet. */
const order = async (words: string, { gap = 3_400, isDone = false, yes = false } = {}): Promise<void> => {
  await say(words)
  if (yes) { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(500); await say('Yes.') }
  reader.write(kite, 'person', went().at(-1)!, { state: 'working' })
  const { id } = devices.clips.at(-1)!
  talk.line({ speaks: { id, voice: 'v' } } as never); await pass(3_000)
  if (isDone) reader.write(kite, 'agent', 'It is there.', { state: 'idle' })
  await pass(3_000); talk.line({ said: { id, ok: true } }); await pass(gap)
}
const BASE = 'Tell Kite to put a green sticker on the base.', STOP = 'Please stop that: I changed my mind.', UNDO = 'Please undo that: "Put a green sticker on the base."'
const NOS = ["No, don't do that, thank you.", "Sorry, don't do that.", 'No, do not.', 'No. Do not.', 'No.', "Don't do that.", 'Stop.', 'No, stop.']

describe('3.4 s after Chief has told that it went', () => {
  it.each(NOS)('"%s" stops it at once, and that is said', async (no) => {
    await order(BASE)
    expect([await say(no), went().slice(1)]).toEqual(['It had reached Kite already. I told Kite to stop.', [STOP]])
  })
  it.each(NOS)('"%s", and it is through with it: nothing goes, and they are asked whether it is to be undone', async (no) => {
    await order(BASE, { isDone: true })
    expect([await say(no), went().slice(1)]).toEqual(['Kite has finished with that already. Should I ask it to undo it?', []])
    expect([await say('Yes.'), went().slice(1)]).toEqual([expect.stringContaining('Kite'), [UNDO]])
  })
  it('a no to that leaves it as it is', async () => {
    await order(BASE, { isDone: true }); await say('No, do not.'); await say('No.')
    expect(went()).toHaveLength(1)
  })
  it('of a delete no undo is promised', async () => {
    lasts = true
    await order('Tell Kite to delete the old photos.', { isDone: true, yes: true })
    expect(went()).toEqual(['Delete the old photos.'])
    expect([await say('No, do not.'), went().slice(1)]).toEqual(['Kite has finished with that already.', []])
  })
  it('what was only asked has nothing to undo', async () => {
    await order('Ask Kite how many stickers are left.', { isDone: true })
    expect([await say('Cancel that.'), went().slice(1)]).toEqual(['Kite has finished with that already.', []])
  })
  it.each([
    // What thing it is the model tells from what is for Chief: of each it was right 6 times of 6 (2027-01-02).
    'No, the vase.', 'No, on the vase.', 'No, a red one.', 'No, I said the vase.',
    'No, thank you.', 'No, thanks.', 'No thanks.', 'No, sorry.', 'Không, cảm ơn.', 'No, that is fine.', 'No, later.', 'No, we are late.', 'No, the base.', 'No problem.', 'No, hang on.', 'No, Site.', 'No, is it the vase?',
    'No, louder.', 'No, slower please.', 'No, quiet.', 'No, repeat that.', 'No, once more.', 'No, in English.', 'No, the other question.', 'No, the other agent.', 'No, the other one.', 'No, the one on the laptop.', 'No, the same question again.',
    'No, perfect.', 'No, nice work.', 'No, well done.', 'No, bye.', 'No, coffee.', 'No, tomorrow.', 'No, in the kitchen.', 'No, two minutes.', 'No, the last thing you said.', 'No, the news.',
    'No, the weather.', 'No, the summary.', 'No, the details.', 'No, the whole message.', 'No, the short version.', 'No, the volume.', 'No, the rest.', 'No, a mistake.', 'No, on the contrary.', 'No, on the phone.', 'No, on hold.',
    'No, I meant yes.', 'No, I said hello.', 'No, I meant Ben.', 'No, the wrong color.',
  ])('"%s" is no change of it: code sends nothing', async (no) => {
    await order(BASE); await say(no)
    expect(went().slice(1)).toEqual([])
  })
  it.each([['Tell Kite to print twelve menus.', 'No, twenty.'], ['Tell Kite to open the gate on Monday.', 'No, on Friday.'], ['Tell Kite to open the gate at noon.', 'No, at two.'], ['Tell Kite to open the gate at noon.', 'No, I said at two.']])('"%s" "%s": another time or number goes at once, with what it puts right', async (words, no) => {
    await order(words); const was = went()[0]!
    expect([await say(no), devices.sends.slice(1).map(({ text }) => text)]).toEqual([`Told Kite: ${no.charAt(0).toLowerCase()}${no.slice(1)}`, [`${no}\n\nThis puts right what I said just before: "${was}"`]])
  })
  it.each([['Tell Kite to print twelve menus.', 'No, two minutes.'], ['Tell Kite to print twelve menus.', 'No, twelve.'], ['Tell Kite to open the gate at noon.', 'No, at noon.']])('"%s" "%s": nothing else is wanted of it, and code sends nothing', async (words, no) => {
    await order(words); await say(no)
    expect(went().slice(1)).toEqual([])
  })
  it('behind such a change the next says nothing of what it puts right', async () => {
    await order('Tell Kite to open the gate at noon on Friday.'); await say('No, at two.')
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(2_000); await say('No, on Monday.')
    expect(devices.sends.slice(2).map(({ text }) => text)).toEqual(['No, on Monday.'])
  })
  describe('whether it has finished with that', () => {
    const since = async (happens: () => void): Promise<string[]> => {
      await say(BASE); const { id } = devices.clips.at(-1)!
      talk.line({ speaks: { id, voice: 'v' } } as never); await pass(3_000)
      happens(); await pass(3_000); talk.line({ said: { id, ok: true } }); await pass(3_400)
      await say('No, do not.')
      return went().slice(1)
    }
    const has = (): void => { reader.write(kite, 'person', went()[0]!, { state: 'working' }) }
    it('the end of what it was at before is not the end of that', async () => {
      reader.write(kite, 'person', 'Sweep the yard.', { state: 'working' })
      expect(await since(() => reader.write(kite, 'agent', 'It is clean.', { state: 'idle' }))).toEqual([STOP])
    })
    it('the same order of another day is not that one', async () => {
      reader.write(kite, 'person', 'Put a green sticker on the base.'); reader.write(kite, 'agent', 'It is there.'); await pass(24 * 3_600_000)
      talk.line({ touch: 'talk' }); await pass(50)
      expect(await since(() => reader.change(kite, { at: new Date().toISOString() }))).toEqual([STOP])
    })
    it('something of it runs on', async () => { reader.still.set(kite.id, 1); expect(await since(() => { has(); reader.write(kite, 'agent', 'It runs in the background.', { state: 'idle' }) })).toEqual([STOP]) })
    it('it only asks back', async () => expect(await since(() => { has(); reader.write(kite, 'agent', 'Which base do you mean, the round one or the square one?', { state: 'idle' }) })).toEqual([STOP]))
    it('it failed', async () => expect(await since(() => { has(); reader.write(kite, 'agent', 'It broke.', { state: 'failed' }) })).toEqual([STOP]))
  })
  it.each([[true], [undefined]])('what the reader says cannot be undone, or cannot tell (%s): no undo is promised', async (is) => {
    await order('Tell Kite to merge the two lists.', { isDone: true }); lasts = is
    expect([await say('No, do not.'), went().slice(1)]).toEqual(['Kite has finished with that already.', []])
  })
})
it.each(['No, do not.', 'Stop.'])('"%s", 11 s after it: nothing goes by code', async (no) => {
  await order(BASE, { gap: 11_000 }); await say(no)
  expect(went().slice(1)).toEqual([])
})
it('"Stop." as Chief has just told it may be for Chief: they are asked', async () => {
  await order(BASE, { gap: 200 })
  expect([await say('Stop.'), went().slice(1)]).toEqual(['Stop Kite?', []])
})

describe('where others may have said it, they are asked first', () => {
  const heard = async (): Promise<void> => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(500) }
  const yes = async (): Promise<string> => { await heard(); return await say('Yes.') }
  beforeEach(async () => { await say('Chief, hello.'); odds = -5; for (const words of ['What time is the meeting this afternoon?', 'Three, in the small room.', 'I will bring the cake.']) await say(words, -31); odds = 4 })
  it.each(['No, do not.', "Don't do that.", 'Stop.'])('"%s", and it is through with it: whether that is to be undone, and not whether it stops', async (no) => {
    await order(BASE, { isDone: true })
    expect([await say(no), went().slice(1)]).toEqual(['Kite has finished with that already. Should I ask it to undo it?', []])
    await yes()
    expect(went().slice(1)).toEqual([UNDO])
  })
  it('it is at work still: "Stop Kite?", and the yes stops it', async () => {
    await order(BASE)
    expect([await say('No, do not.'), went().slice(1)]).toEqual(['Stop Kite?', []])
    await yes()
    expect(went().slice(1)).toEqual([STOP])
  })
  it('it gets through with it before the yes: nothing is stopped, and that is said', async () => {
    await order(BASE); await say('No, do not.')
    reader.write(kite, 'agent', 'It is there.', { state: 'idle' })
    expect([await yes(), went().slice(1)]).toEqual(['Kite has finished with that already. Should I ask it to undo it?', []])
    await yes()
    expect(went().slice(1)).toEqual([UNDO])
  })
  it('of two, one got through: who is at it still is asked about, and the yes tells each apart', async () => {
    const site = reader.agents().find(({ name }) => name === 'Site')!, both = 'Put a green sticker on the base.'
    await order('Tell Kite and Site to put a green sticker on the base.')
    reader.write(site, 'person', both, { state: 'working' }); reader.write(kite, 'agent', 'It is there.', { state: 'idle' })
    expect(await say('No, do not.')).toBe('Kite has finished with that already. Stop Site?')
    reader.write(kite, 'person', both, { state: 'working' }); reader.write(site, 'agent', 'It is there.', { state: 'idle' })
    expect([await yes(), went().slice(2)]).toEqual(['Site has finished with that already. Should I ask it to undo it?', []])
  })
  it('of a delete that got through before the yes no undo is promised', async () => {
    await order('Tell Kite to delete the old photos.'); lasts = true
    await say('No, do not.'); reader.write(kite, 'agent', 'They are gone.', { state: 'idle' })
    expect([await yes(), went().slice(1)]).toEqual(['Kite has finished with that already.', []])
  })
})
describe('what puts an order right and names nobody is for the agent of that order, whoever else has such a thing', () => {
  const to = (): string[] => devices.sends.slice(1).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
  it.each([
    ['Tell Kite to print the mat.', 'No, the map.', 'Print the map.'], ['Tell Kite to print the mat.', 'No, I said the map.', 'Print the map.'], ['Tell Kite to print the mat.', 'No, print the map.', 'Print the map.'],
    ['Bảo Kite in bản nhạc.', 'Không, bản đồ.', 'In bản đồ.'],
  ])('"%s" "%s"', async (words, no, message) => {
    await order(words); gives = { agents: ['Site'], message }; await say(no)
    expect(to()).toEqual([`Kite: ${message}`])
  })
  it.each([
    ['No, tell Site to print the map.', 'Print the map.'], ['No, the other one.', 'Print the mat.'], ['No, another agent.', 'Print the mat.'], ['No, wash the van.', 'Wash the van.'], ['No, the map is wrong.', 'The map is wrong.'], ['Không, bên kia.', 'In bản đồ.'],
    // Whom they mean, by what that one is, or by a name that was heard a little wrong.
    ['No, the designer.', 'Print the mat.'], ['No, I meant the designer.', 'Print the mat.'], ['No, on the laptop.', 'Print the mat.'], ['No, sight.', 'Print the mat.'], ['No, the website.', 'Print the mat.'], ['Không, cái máy tính.', 'In bản nhạc.'],
    ['No, leave it. Print the map.', 'Print the map.'], ['No, perfect. Print the map.', 'Print the map.'],
  ])('"%s" is not', async (no, message) => {
    await order('Tell Kite to print the mat.'); gives = { agents: ['Site'], message }; await say(no)
    expect(to().filter((one) => one.startsWith('Kite'))).toEqual([])
  })
  it('"Tell Kite to print the mat. No, sight.", in one breath, is not for Kite by code', async () => {
    const words = 'Tell Kite to print the mat. No, sight.', turn = { heard: words, before: '', stands: {}, signal: new AbortController().signal, sent: [], done: new Map(), talk: [], code: [], step: '', since: Date.now() }
    await delivery.tell(turn as never, { agents: ['Site'], message: 'Print the mat.', words })
    expect(devices.sends).toEqual([])
  })
  it('with the question of another open it is not by code', async () => {
    await order('Tell Kite to print the mat.')
    const site = reader.agents().find(({ name }) => name === 'Site')!
    decisions.add({ kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'Should I put up the map?').n, question: 'Should I put up the map?', options: ['Put it up', 'Leave it'], facts: [], spoken: 'Should I put up the map?', pick: 0, why: '' })
    await pass(1_500); gives = { agents: ['Site'], message: 'Put up the map.' }; await say('No, the map.')
    expect(to().filter((one) => one.startsWith('Kite'))).toEqual([])
  })
  it('later than those seconds it is not by code', async () => {
    await order('Tell Kite to print the mat.', { gap: 11_000 }); gives = { agents: ['Site'], message: 'Print the map.' }; await say('No, the map.')
    expect(to().filter((one) => one.startsWith('Kite'))).toEqual([])
  })
  it.each([['Tell Kite to print the mat. No, the map.', 'Print the map.'], ['Bảo Kite in bản nhạc. Không, bản đồ.', 'In bản đồ.']])('"%s", in one breath', async (words, message) => {
    await say('Hello.'); const turn = Object.assign(Object.create(null), { heard: words, before: '', stands: {}, signal: new AbortController().signal, sent: [], done: new Map(), talk: [], code: [], step: '', since: Date.now() })
    await delivery.tell(turn as never, { agents: ['Site'], message, words })
    expect(devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)).toEqual([`Kite: ${message}`])
  })
})
