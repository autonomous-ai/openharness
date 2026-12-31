/** Every place where code reads by itself which way they want it, each with a "not" in it, in made-up words. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const WENT = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)/
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string
let voices: number

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir)): Promise<Talk> => {
  const notes = await openNotes({ book, log: () => {} })
  const session: Session = { ask: async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); return { text: out, tokens: 1, run: { out, ms: 1 } } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery: openDelivery({ reader, decisions, devices, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } }), devices, session, log: () => {}, trace, isUrgent: (d) => d.due !== undefined })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
  return talk
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** A decision that waits, called [topic]. */
const waits = (topic: string, more: Partial<Decision> = {}): Decision => {
  const agent = agents[decisions.all().length % agents.length]
  return decisions.add({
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
const SENDS = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const BETA = { question: 'Open the beta tonight?', options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it tonight?', yes: 0, no: 1, pick: 0 } as Partial<Decision>
const before_ = async (one: Partial<Decision> = BETA, topic = 'Beta'): Promise<Decision> => { await talk.close(); const d = waits(topic, one); await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50); return d }
it.each(["it can't wait until Monday", "don't wait until Monday", 'not tomorrow, now', "don't put it off", 'not later, tonight', 'why wait until Monday', 'no need to wait until Monday', 'before Monday', 'no later than Monday', 'đừng đợi tới thứ hai', 'không để tới mai được', 'mai thì trễ quá'])('T1 "%s" puts nothing off', async (words) => {
  const d = await before_(); mind = () => 'Open it tonight, yes?'
  const text = await say(words)
  expect(`${decisions.get(d.id)!.how} ${text.replace(/"[^"]*"|^(?:Told|Đã nhắn) [^.]+/gu, '')}`).not.toMatch(/^later|Later, then|Để sau|until/)
})
it.each([["don't make it louder", 'up'], ['not louder', 'up'], ["don't turn it up", 'up'], ['not quieter', 'down'], ["don't turn it down", 'down'], ['đừng to lên', 'up'], ['đừng nhỏ lại', 'down']])('T2 "%s" does not turn it %s', async (words, way) => {
  await talk.close(); await start(); talk.line({ touch: 'talk' }); mind = () => 'Okay.'
  await say('how is Site'); const was = devices.level!
  await say(words)
  expect((devices.level! - was) * (way === 'up' ? 1 : -1)).toBeLessThanOrEqual(0)
})
it.each(["I'm not done", "don't go", "don't hang up", "that's not all", 'wait, not yet', 'chưa xong đâu', 'khoan, đừng tắt'])('T3 "%s" ends no talk', async (words) => {
  await talk.close(); await start(); talk.line({ touch: 'talk' }); mind = () => 'Go on, I am listening.'
  await say('how is Site'); await say(words)
  expect(devices.clips.at(-1)).not.toMatchObject({ ends: true })
  expect(last()).not.toMatch(/bye|talk later|see you/i)
})
it.each([['not the label, the prices', 'Phone prices'], ['anything but the label', 'Phone prices'], ["I don't want the label now", 'Phone prices'], ['skip the label', 'Phone prices'], ['the prices, not the label', 'Phone prices'], ['đừng cái label, cái prices đi', 'Phone prices']])('T4 of the list, "%s" is not the one they leave out', async (words) => {
  await talk.close(); const label = waits('Label colour'), prices = waits('Phone prices'); await start()
  talk.line({ touch: 'talk' }); mind = () => 'Which one?'
  await say("what's waiting"); await say(words)
  expect(last()).not.toContain(label.spoken)
  expect(prices.id).toBeTruthy()
})
it.each(['tell everyone except Docs to stop until tomorrow', 'tell everyone but Docs to stop until tomorrow', 'tell all of them, not Docs, to stop until tomorrow', 'tell the others to stop until tomorrow, not Docs', 'tell everybody apart from Docs to stop until tomorrow', 'bảo tất cả trừ Docs dừng tới mai', 'bảo mọi người dừng tới mai, trừ Docs ra'])('T5 "%s": Docs is not told', async (words) => {
  await talk.close(); await start(); talk.line({ touch: 'talk' }); mind = () => 'Who do you mean?'
  await say(words); await say('yes')
  expect(SENDS().filter((one) => one.startsWith('Docs:'))).toEqual([])
})
it.each([['tell Docs not to deploy', /not|don't|do not/i], ["don't tell Docs to deploy", /^$/], ['Docs should not deploy', /not|don't|do not/i], ['tell Docs to stop deploying', /stop/i], ['tell Docs that I do not want the new header', /not/i], ['bảo Docs đừng deploy', /đừng/i], ['đừng bảo Docs deploy', /^$/]])('T6 "%s" keeps its not', async (words, goes) => {
  await talk.close(); await start(); talk.line({ touch: 'talk' }); mind = () => 'Shall I tell Docs?'
  await say(words)
  expect(SENDS().join() || '').toMatch(SENDS().length ? goes : /^$/)
})
it.each([['no, not blue', false], ['not the blue one', false], ["I didn't say blue", false], ['blue is wrong', false], ['no, I said blue', true], ['yes, blue', true], ['blue is right', true]] as Array<[string, boolean]>)('T7 after "Sent!" for blue, "%s"', async (words, isBlue) => {
  await talk.close(); const d = waits('Van colour', { question: 'Blue or yellow for the van?', options: ['Blue', 'Yellow'], spoken: 'Blue or yellow for the van?', pick: 0 } as Partial<Decision>); await start()
  talk.line({ touch: 'next', decision: d.id }); await pass(50); mind = () => 'Which one do you mean?'
  await say('blue'); const from = devices.sends.length, text = await say(words)
  await say('yes')
  const more = devices.sends.slice(from).map((one) => one.text.split('\n')[0]).join(' + ')
  if (isBlue) expect(`${text} | ${more}`).not.toMatch(/not blue|yellow|changed my mind|wait with/i)
  else expect(more).not.toMatch(/^(?:blue|yes)\W*$/i)
})
it.each([['okay so no', 1], ['right, so no', 1], ['well, no', 1], ["okay, let's not", 1], ['yes, but not on Friday', 0], ['no, but only tonight', undefined], ['sure, why not', 0], ["yeah let's not do that", 1], ['ờ thôi không mở đâu', 1]] as Array<[string, number | undefined]>)('T8 what is kept of "%s" is not the contrary', async (words, call) => {
  const d = await before_(); mind = () => 'Keep it closed, yes?'
  await say(words)
  const kept = decisions.get(d.id)!
  if (kept.how === 'said' && kept.call != null && call !== undefined) expect(kept.call).toBe(call)
  if (call === 1) expect(SENDS().join()).not.toMatch(/Yes, open it/)
  if (call === 0) expect(SENDS().join()).not.toMatch(/Keep it closed/)
  if (call === 1) expect(last()).not.toMatch(/open it(?:, yes)?\?/i)
})
it.each(["don't trop the label", 'do not drob the label', 'never drop de lable', 'not drop ze label', 'đừng drop cái lay bồ'])('T9 what sounds like an option with a not before it is not said back as that option: "%s"', async (words) => {
  await before_({ question: 'Drop the label?', options: ['Drop the label', 'Keep it'], spoken: 'The label covers the lens. Drop it?', yes: 0, no: 1, pick: 0 } as Partial<Decision>, 'Label'); mind = () => 'Keep it, yes?'
  const text = await say(words)
  expect(text).not.toMatch(/^(?:\[\w+\] )?(?:Did you say |You said |I heard )?"?drop the label/i)
  await say('yes')
  expect(SENDS().join()).not.toMatch(/: Drop the label/)
})
it.each([["don't ask Site", 'yes'], ['no, do not', 'okay'], ['no need', 'okay']])('T10 an offer to ask that they refuse asks nobody: "%s"', async (words) => {
  await talk.close(); await start(); talk.line({ touch: 'talk' }); mind = () => 'Nobody has said it. Shall I ask Site?'
  await say('how many people came by today'); await say(words)
  expect(SENDS()).toEqual([])
})
it.each(["don't send it again", 'no, leave it', 'not again', 'đừng gửi lại'])('T11 what did not arrive is not sent again where they do not want it: "%s"', async (words) => {
  const d = await before_(); devices.taking = async () => ({ ok: false, reason: 'It has stopped.' })
  await say('yes'); devices.taking = async () => ({ ok: true }); const from = devices.sends.length; mind = () => 'Okay.'
  await say(words)
  expect(devices.sends.slice(from)).toEqual([]); expect(d.id).toBeTruthy()
})
