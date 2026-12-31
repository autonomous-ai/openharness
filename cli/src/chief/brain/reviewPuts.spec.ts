/** Code may refuse and ask back, and never puts forward what an agent would get, where neither they nor the model said it. Made-up words. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, lastsByWords } from './testing/fakes.js'

const WENT = /^(?:Sent to [^!]+!|Done, it is with [^.]+\.|It is with [^.]+ now\.)/
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string
let voices: number

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir)): Promise<Talk> => {
  const notes = await openNotes({ book, log: () => {} })
  const session: Session = { ask: async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); return { text: out, tokens: 1, run: { out, ms: 1 } } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery: openDelivery({ lasts: lastsByWords, reader, decisions, devices, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } }), devices, session, log: () => {}, trace, isUrgent: (d) => d.due !== undefined })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
  return talk
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** A decision that waits, called [topic]. */
const waits = (topic: string, more: Partial<Decision> = {}): Decision => {
  const agent = agents[decisions.all().length % agents.length]
  return decisions.add({ isPrivate: false,
    kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', `${topic}?`).n, question: `${topic}?`, options: ['Yes, do it', 'No, leave it'], facts: [], spoken: `The ${topic.toLowerCase()} are ready. Shall we take them?`, pick: 0, why: 'x', yes: 0, no: 1, topic, ...more,
  })
}
/** What Chief says next to [words], '' for nothing. */
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await pass(50)
  return devices.clips.length > from ? devices.clips.at(-1)!.text : ''
}
const last = (): string => devices.clips.at(-1)?.text ?? ''

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  dir = folder()
  reader = new FakeReader()
  devices = new FakeDevices()
  agents = ['Site', 'Docs', 'Shop', 'Mail', 'Cleaner'].map((name) => reader.add(name))
  steps = new Map()
  asked = []
  voices = 0
  mind = () => '<say>[calm] It is fine.</say>'
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
/** These were there before, and Chief had just begun a talk with them: for an hour it begins none. */
const there = async (...topics: string[]): Promise<Decision[]> => {
  await talk.close()
  const all = topics.map((topic) => waits(topic))
  new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, began: all.map(({ id }) => id) })
  await start()
  return all
}


// Code never turns their meaning round (the lead, 2026-12-29, 15:51): they say four times that a thing is not needed, and it went as a yes.
const GOT = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const puts_ = async (one: Partial<Decision>, topic = 'Lamp update'): Promise<Decision> => { await talk.close(); const d = waits(topic, one); await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50); return d }
const LAMPS = { question: 'Ship the lamp update to customers tomorrow at 8?', options: ['Yes, ship it tomorrow at 8', 'No, hold it'], spoken: 'The lamp update has four fixes. Ship it to customers tomorrow at 8?', yes: 0, no: 1, pick: 0 } as Partial<Decision>
const COLOUR = { question: 'Dark green or light green for the box?', options: ['Dark green', 'Light green'], spoken: 'The box needs a colour. Dark green, or light green?', pick: 0 } as Partial<Decision>
const FIX = { question: 'Fix the old import, or leave it?', options: ['Fix it', 'Leave it'], spoken: 'The old import is broken. Fix it, or leave it?', pick: 0 } as Partial<Decision>
it('P1 the walk: a release that they hand to somebody, with an "Okay" of its own in it, is no yes to customers', async () => {
  const d = await puts_(LAMPS); mind = () => 'Which agent do you mean?'
  const agent = reader.agent(d.agent)!.name
  for (const words of [`Just send it to ${agent} and have ${agent} handle it. Oh, ${agent}. Okay. ${agent} it is.`, 'Sure.', 'Okay.']) { await say(words); expect(GOT().filter((one) => /ship it/i.test(one))).toEqual([]) }
})
it.each(['okay, Shelf can do it', 'sure, Docs asked for it', 'yes, I told Docs', 'go to the shop', 'go back to yellow', 'go with Docs first', 'yes, like Docs', 'Docs. Okay. Docs it is.', 'all right, Docs then', 'okay so Docs has the list', 'ừ, Docs làm đi', 'được, cái của Docs'])('P2 "%s", and then "Sure.": the option they never said does not go', async (words) => {
  await puts_(LAMPS); mind = () => 'Which one do you mean?'
  const text = await say(words)
  expect(text).not.toMatch(/^(?:\[\w+\] )?(?:Yes|No) to |: (?:đồng ý|không), đúng không/)
  await say('Sure.')
  expect(GOT().filter((one) => /: (?:Yes, ship it|No, hold it)/.test(one))).toEqual([])
})
const SIZE = { question: 'Ten or twenty boxes?', options: ['Ten boxes', 'Twenty boxes', 'None'], spoken: 'The shelf is empty. Ten boxes, twenty, or none?', pick: 0 } as Partial<Decision>
it.each([['COLOUR', COLOUR], ['SIZE', SIZE]] as Array<[string, Partial<Decision>]>)('P3 a yes to "this, or that?" puts neither forward (%s)', async (_, one) => {
  for (const words of ['Yes.', 'yeah', 'okay', 'sure', 'go ahead', 'do it', 'Mhmm', 'agreed', 'ừ']) {
    await puts_(one); mind = () => 'Which of the two?'
    const text = await say(words)
    expect(text, words).toMatch(/\?$/)
    expect(text, words).not.toMatch(/^(?:\[\w+\] )?(?:Dark green|Light green|Ten boxes|Twenty boxes|None)(?:, (?:yes|right|đúng không))?\?$/i)
    await say('Sure.')
    expect(GOT(), words).toEqual([])
  }
})
it.each(['No.', 'nah', 'nope', "don't", 'neither'])('P4 a no to two colours puts neither forward: "%s"', async (words) => {
  await puts_(COLOUR); mind = () => 'Which of the two?'
  const text = await say(words)
  expect(text).not.toMatch(/^(?:\[\w+\] )?(?:Dark green|Light green)(?:, (?:yes|right))?\?$/i)
  await say('Sure.')
  expect(GOT()).toEqual([])
})
it('P5 nor does a no to the one of them that was said back put the other forward', async () => {
  const d = await puts_(COLOUR); mind = (async () => { const turn = talk.turn(); if (turn) await openDelivery({ lasts: lastsByWords, reader, decisions, devices, trace }).decide(turn, { decision: d.id, option: 'Dark green', words: turn.heard, clear: false } as never); return 'Dark green, yes?' }) as unknown as typeof mind
  await say('well, the, you know, that one'); const text = await say('no'); await say('Sure.')
  expect(text).not.toMatch(/Light green, (?:yes|right)\?/i); expect(GOT()).toEqual([])
})
it.each(['I love the new logo', 'thanks for the lift', 'the ones on the left', 'he left early', 'mix it well', 'the sixth one'])('P6 what only sounds like the one word of an option is not said back as that: "%s"', async (words) => {
  await puts_(FIX); mind = () => 'I see.'
  expect(await say(words)).not.toMatch(/^(?:\[\w+\] )?(?:Leave it|Fix it)\?/i)
  await say('Sure.'); expect(GOT()).toEqual([])
})
it.each(["I'm not sure who does that", 'that is not what I asked', 'nobody told me about it', 'I do not know the import'])('P7 a "not" somewhere in it is no answer to be said back: "%s"', async (words) => {
  for (const one of [LAMPS, FIX]) { await puts_(one); mind = () => 'Okay.'; const text = await say(words); expect(text, words).not.toMatch(/^(?:\[\w+\] )?(?:Hold it|No, hold it|Leave it), (?:yes|right)\?/i); await say('Sure.'); expect(GOT().filter((it) => /: (?:Yes, ship it|No, hold it|Fix it|Leave it)/.test(it)), words).toEqual([]) }
})
it.each(['sorry', 'Sorry.', 'oh sorry', 'xin lỗi'])('P8 "%s" after "Sent!" puts no order to wait forward', async (words) => {
  await puts_(COLOUR); await say('dark green'); mind = () => 'No problem.'
  expect(await say(words)).not.toMatch(/to wait|khoan/i)
  const from = devices.sends.length; await say('Sure.'); expect(devices.sends.slice(from)).toEqual([])
})
it.each([['yes', LAMPS, /Yes, ship it/], ['no', LAMPS, /No, hold it/], ['dark green', COLOUR, /Dark green/], ['the second one', COLOUR, /Light green/], ['fix it', FIX, /Fix it/], ['no, leave it', FIX, /Leave it/]] as Array<[string, Partial<Decision>, RegExp]>)('P9 and what they do say goes as it did: "%s"', async (words, one, goes) => {
  await puts_(one); mind = () => 'Which one?'
  const text = await say(words); if (!GOT().length && /\?$/.test(text)) await say('yes')
  expect(GOT().join()).toMatch(goes)
})
it('P10 in a talk in the other language both are asked in that one, by the model, and none is put forward', async () => {
  await puts_(COLOUR); mind = ((text: string) => (/At most ten words/.test(text) ? '<say>Xanh đậm hay xanh nhạt?</say>' : '<say>Ừ.</say>')) as unknown as typeof mind
  expect(await say('ừ làm đi')).toBe('Xanh đậm hay xanh nhạt?')
  await say('ừ'); expect(GOT()).toEqual([])
})
it('P11 and so is the question itself, where their yes may have been to something else', async () => {
  await puts_(LAMPS); mind = ((text: string) => (/At most ten words/.test(text) ? '<say>Gửi bản mới cho khách tám giờ sáng mai nhé?</say>' : '<say>Bốn chỗ sửa.</say>')) as unknown as typeof mind
  reader.add('Shelf'); await say('bảo Shelf chờ tới mai nhé'); const sent = GOT().length
  const text = await say('ừ')
  expect(GOT().slice(sent).filter((one) => /ship it/i.test(one)).length === 0 || /đã|gửi rồi|xong/i.test(text)).toBe(true)
  expect(text).not.toMatch(/Ship it to customers/)
})
it('P12 where two agents wait on the answer, both are named before it goes to both', async () => {
  await talk.close(); const shelf = reader.add('Shelf')
  const d = waits('Lamp update', { ...LAMPS, spoken: 'Two agents ask this. The lamp update has four fixes. Ship it to customers tomorrow at 8?', also: [{ agent: shelf.id, message: reader.write(shelf, 'agent', 'Ship the lamps?').n }] } as Partial<Decision>)
  await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50); mind = () => 'Which one?'
  const text = await say('yes, Docs can do it'), first = reader.agent(d.agent)!.name
  expect(text).toMatch(new RegExp(`Shall I tell ${first} and Shelf: yes, Docs can do it\\?`))
  // It goes to customers: read back whole, with both.
  expect(await say('yes')).toMatch(new RegExp(`^(?:\\[\\w+\\] )?.*[Ss]hould I ask ${first} and Shelf to ship`))
  expect(GOT()).toEqual([])
  await say('yes')
  expect(GOT().map((one) => one.split(':')[0]).sort()).toEqual([first, 'Shelf'].sort())
})
