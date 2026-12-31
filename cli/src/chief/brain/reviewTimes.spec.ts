/** Wanting time, and the plainest answers: what is an option is that option, and what only tells something is no answer. Made-up words. */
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
const OUT = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const asks_ = async (question: string, options: string[], yes: number | undefined, no: number | undefined, spoken = question): Promise<Decision> => { await talk.close(); const d = waits('Beta', { question, options, spoken, ...(yes !== undefined && { yes }), ...(no !== undefined && { no }), pick: 0 } as Partial<Decision>); await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50); return d }
it.each([
  ['Close the beta tonight?', ['Yes, close it', 'Keep it open'], 'keep it open'], ['Ship the lamps tonight?', ['Ship them', 'Hold it until tomorrow'], 'hold it until tomorrow'], ['Send the letter now?', ['Send it', 'Ask the team first'], 'ask the team first'],
  ['Close the beta tonight?', ['Yes, close it', 'Keep it open'], 'no, keep it open'], ['Close the beta tonight?', ['Yes, close it', 'Keep it open for now'], 'keep it open for now'], ['Take the old one?', ['Take it', 'Send it back'], 'send it back'], ['Take the old one?', ['Take it', 'Give it back'], 'give it back'],
] as Array<[string, string[], string]>)('W1 "%s" %j: "%s" is that option, and is not put off', async (question, options, words) => {
  const d = await asks_(question, options, 0, 1); mind = () => 'Okay.'
  const text = await say(words)
  expect(`${decisions.get(d.id)!.how ?? 'open'} ${text}`).not.toMatch(/^later/)
  expect(OUT().join() || text).toMatch(new RegExp(`${options[1]}|${words}|\\?$`, 'i'))
})
it.each(['they opened the beta', 'the beta is open', 'the beta is open tonight', 'he opened it already', 'somebody opened it tonight', 'the beta opened on time', 'I thought it was open', 'we opened it yesterday', "it's closed", 'the beta was closed', 'they keep it closed', 'he said keep it closed', 'she wants to open it', 'they want it open'])('W2 what only tells something is no answer by code: "%s"', async (words) => {
  await asks_('Open the beta tonight?', ['Yes, open it', 'Keep it closed'], 0, 1, 'The beta is ready. Open it tonight?'); mind = () => 'I see.'
  await say(words)
  expect(OUT().filter((one) => /Yes, open it|Keep it closed/.test(one))).toEqual([])
})
it.each([['let me think about it', 'open it', /open it/i], ['let me ask the others', 'no, keep it closed', /keep it closed/i], ['give me a day', 'okay, open it', /open it/i]] as Array<[string, string, RegExp]>)('W3 "%s", and then "%s": that is their answer', async (first, then, goes) => {
  const d = await asks_('Open the beta tonight?', ['Yes, open it', 'Keep it closed'], 0, 1, 'The beta is ready. Open it tonight?'); mind = () => 'Okay.'
  expect(await say(first)).not.toMatch(/\?$/)
  expect(decisions.get(d.id)!.how).toBe('later')
  await pass(5_000); talk.line({ touch: 'talk' }); await pass(50)
  await say(then)
  expect(OUT().join()).toMatch(goes)
})
it.each([['go ahead', ['Open it', 'Keep it closed'], /Open it/], ['no, go ahead', ['Open it', 'Keep it closed'], undefined], ['go ahead and close it', ['Open it', 'Keep it closed'], undefined], ["don't go ahead", ['Open it', 'Keep it closed'], undefined], ['go ahead without me', ['Open it', 'Keep it closed'], undefined], ['why not tomorrow', ['Open it', 'Keep it closed'], undefined], ["let's go to lunch", ['Open it', 'Keep it closed'], undefined]] as Array<[string, string[], RegExp | undefined]>)('W4 "%s"', async (words, options, goes) => {
  await asks_('Keep the beta closed?', options, 1, 0); mind = () => 'Which one?'
  await say(words)
  if (goes) expect(OUT().join() || last()).toMatch(goes)
  else expect(OUT().filter((one) => /: (?:Open it|Keep it closed)$/.test(one))).toEqual([])
})
it.each([['no, open it'], ['yeah, close it'], ['no, do open it']])('W5 a yes or no that goes the other way than what comes after it is asked back: "%s"', async (words) => {
  await asks_('Open the beta tonight?', ['Yes, open it', 'Keep it closed'], 0, 1); mind = () => 'Which one?'
  const text = await say(words)
  expect(OUT().filter((one) => /: (?:Yes, open it|Keep it closed)$/.test(one))).toEqual([]); expect(OUT().length ? 'own words' : text).toMatch(/own words|\?$/)
})
/** The model takes it for that option. */
const takesIt = (option: string): void => { mind = (async () => { const turn = talk.turn(), d = decisions.open()[0]; if (turn && d) await openDelivery({ lasts: lastsByWords, reader, decisions, devices, trace }).decide(turn, { decision: d.id, option, words: turn.heard, clear: true } as never); return '<say>[calm] I see.</say>' }) as unknown as typeof mind }
it.each(['they want it open', 'they opened the beta', 'the beta is open', 'he said open it', 'she wants to open it', 'everybody wants it open', "it's open", 'somebody opened it tonight', 'the team is happy to open it', 'họ muốn mở', 'they said yes'])('W6 what is told of others is no answer, whatever the model takes it for: "%s"', async (words) => {
  await asks_('Open the beta tonight?', ['Yes, open it', 'Keep it closed'], 0, 1, 'The beta is ready. Open it tonight?'); takesIt('Yes, open it')
  const text = await say(words)
  expect(OUT()).toEqual([]); expect(text).toMatch(/\?$/)
})
it.each(["that's fine with me", 'it is fine, open it', 'they want it, so open it', 'the euros are tested, open it', 'I said open it', "it's okay to open it", 'it is good to go', 'yes, they want it too', 'they are right, open it', 'I want it open', "let's open it", 'okay, that is fine'])('W7 and what is theirs goes, with others in it as well: "%s"', async (words) => {
  await asks_('Open the beta tonight?', ['Yes, open it', 'Keep it closed'], 0, 1, 'The beta is ready. Open it tonight?'); takesIt('Yes, open it')
  const text = await say(words); if (!OUT().length && /\?$/.test(text)) await say('yes')
  expect(OUT()).toHaveLength(1)
})
const greens = (): Promise<Decision> => asks_('Dark green or light green for the box?', ['Dark green', 'Light green'], undefined, undefined, 'The box needs a colour. Dark green, or light green?')
it.each(['dark green is nicer', "it's the dark green one", 'the dark green was my first thought', 'dark green is what I had in mind', 'mine is the dark green'])('W8 of two things "%s" is their choice', async (words) => {
  await greens(); takesIt('Dark green')
  const text = await say(words); if (!OUT().length && /\?$/.test(text)) { expect(text).toMatch(/dark green/i); await say('yes') }
  expect(OUT().join()).toMatch(/Dark green/i)
})
it.each(['they want dark green', 'everybody likes the dark green', 'Docs said dark green', 'she thinks dark green is nicer'])('W9 and "%s" is that of others', async (words) => {
  await greens(); takesIt('Dark green')
  expect(await say(words)).toMatch(/\?$/); expect(OUT()).toEqual([])
})
