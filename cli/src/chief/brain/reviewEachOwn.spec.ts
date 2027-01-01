/** An answer and an order in one breath: only a yes or a no that is one goes as the answer. "Okay, tell Shelf to wait" has none. Made-up words. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys, readsSent } from './testing/fakes.js'

const WENT = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)/
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string
let voices: number

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir)): Promise<Talk> => {
  const notes = await openNotes({ book, log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } })
  const session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); return { text: out, tokens: 1, run: { out, ms: 1 } } }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery, devices, session, log: () => {}, trace, isUrgent: (d) => d.due !== undefined, claims: readsSent((one) => one === 'It is fine.') })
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
const WENT_ = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const open_beta = async (): Promise<Decision> => { await talk.close(); reader.add('Shelf'); const d = waits('Beta', { question: 'Open the beta to the testers tonight?', options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?', yes: 0, no: 1, pick: 0 } as Partial<Decision>); await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50); return d }
it.each(['okay, tell Shelf to wait', 'ok tell Shelf to wait', 'sure, tell Shelf to wait', 'right, tell Shelf to wait', 'okay then tell Shelf to wait', 'good, tell Shelf to wait', 'go ahead and tell Shelf to wait', 'tell Shelf to wait, okay.', 'tell Shelf to wait, ok', 'alright, tell Shelf to wait', 'okay so tell Shelf to wait', 'fine, tell Shelf to wait', 'exactly, tell Shelf to wait', 'được, bảo Shelf chờ', 'ừ bảo Shelf chờ', 'yeah so tell Shelf to wait'])('E1 "%s" is no yes to the question before them', async (words) => {
  const d = await open_beta(); mind = () => '<say>[calm] Okay.</say>'
  await say(words)
  expect(WENT_().filter((one) => /Yes, open it/.test(one)), decisions.get(d.id)!.how).toEqual([])
})
it.each([['yes, and tell Shelf to wait', /Yes, open it/], ['no, and tell Shelf to wait', /Keep it closed/], ['yes, open it, and tell Shelf to wait', /Yes, open it/], ['keep it closed, and tell Shelf to wait', /Keep it closed/], ['yes. And tell Shelf to wait.', /Yes, open it/]] as Array<[string, RegExp]>)('E2 and "%s" gives each its own', async (words, answer) => {
  await open_beta(); mind = () => '<say>[calm] Okay.</say>'
  await say(words); await pass(3_000)
  expect(WENT_().sort().join(' + ')).toMatch(/Shelf: Wait/); expect(WENT_().join(' + ')).toMatch(answer)
})
it.each(['no, tell Shelf to wait', 'no tell Shelf instead'])('E3 "%s" may say whom: nothing goes to the one that asks that they did not say', async (words) => {
  await open_beta(); mind = () => '<say>[calm] Okay.</say>'
  await say(words); expect(WENT_().filter((one) => /Yes, open it/.test(one))).toEqual([])
})

// Right after a question: a colleague's sentence with the verb of an option is no answer, and theirs, in their own words, goes at once.
const asks = async (question: string, spoken: string, options: string[]): Promise<Decision> => {
  await talk.close(); reader.add('Shelf'); const d = waits('It', { question, options, spoken, yes: 0, no: 1, pick: 0 } as Partial<Decision>); await start()
  talk.line({ touch: 'talk' }); await say('how is Docs'); talk.line({ touch: 'next', decision: d.id }); await pass(50); return d
}
const OPEN: [string, string, string[]] = ['Open the beta to the testers tonight?', 'The beta is ready. Open it to the testers tonight?', ['Yes, open it', 'No, leave it']]
const PRINT: [string, string, string[]] = ['Print the menu on thick paper, or keep the thin one?', 'The menu is ready. Print it on thick paper, or keep the thin one?', ['Print it on thick paper', 'Keep the thin one']]
const SEND: [string, string, string[]] = ['Send the letter now, or hold it?', 'The welcome letter is ready. Send it now, or hold it?', ['Send it now', 'Hold it']]
const TEXTS = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
it.each([...['leave that chair to Tom', 'leave that chair here', 'just leave the cups there', 'leave that door open please', 'open that window for me', 'yes leave the lights on', 'okay open the window', 'just open the window a bit', 'để cái ghế đó cho Tom'].map((one) => [one, OPEN]), ...['keep that chair', 'keep the change', 'keep that seat for me', 'print that letter for Anna', 'no, keep your coat on'].map((one) => [one, PRINT]), ...['hold that door', 'hold the lift', 'hold my cup for a second', 'send that picture to mum', 'yeah hold the lift please'].map((one) => [one, SEND])] as Array<[string, [string, string, string[]]]>)('O1 "%s" is sent to nobody', async (words, question) => {
  const d = await asks(...question); await say(words)
  expect([TEXTS(), decisions.get(d.id)!.how]).toEqual([[], undefined])
})
it.each([...['open it, but not in Europe', 'only for the painters', 'wait until the page is up', 'not before Monday', 'leave it for now', 'leave it closed until the euros are tested', 'open it after lunch', 'yes, but check the links first'].map((one) => [one, OPEN]), ...['keep the thin one for now', 'print it on thick paper, but only two', 'keep the thin paper until Monday', 'the thick one'].map((one) => [one, PRINT]), ...['hold it until Monday', 'hold that', 'hold the letter', 'send the letter tomorrow', 'send it, but without the picture'].map((one) => [one, SEND])] as Array<[string, [string, string, string[]]]>)('O2 "%s" is their answer', async (words, question) => {
  await asks(...question); const said = await say(words)
  expect(TEXTS().length || /\?$/.test(said) || decisions.get(decisions.all()[0]!.id)!.how === 'later').toBeTruthy()
})

// Whoever has just asked something: an order with another agent's name is for that one.
it.each([['tell Docs to stop', 'Please stop what you are doing.'], ['ask Docs to stop it', 'Please stop what you are doing.'], ['bảo Docs dừng lại', 'Dừng việc đang làm nhé.'], ['tell Docs to wait', 'Wait.'], ['please tell Docs to stop', 'Please stop what you are doing.']])('N1 "%s", right after a question of Site\'s', async (words, message) => {
  await talk.close(); const d = waits('Beta', { question: 'Open the beta to the testers?', options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?', yes: 0, no: 1, pick: 0 } as Partial<Decision>); await start()
  talk.line({ touch: 'talk' }); await say('how is Docs'); talk.line({ touch: 'next', decision: d.id }); await pass(50)
  await say(words)
  expect(devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)).toEqual([`Docs: ${message}`]); expect(decisions.get(d.id)!.how).toBeUndefined()
})
it.each(['stop it', 'stop the whole project', 'cancel the project'])('N2 and "%s" is said back, by the name of the one that asks', async (words) => {
  await talk.close(); const d = waits('Beta', { question: 'Open the beta to the testers?', options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?', yes: 0, no: 1, pick: 0 } as Partial<Decision>); await start()
  talk.line({ touch: 'talk' }); await say('how is Docs'); talk.line({ touch: 'next', decision: d.id }); await pass(50)
  expect(await say(words)).toMatch(/Site|say the whole message again/); expect(devices.sends).toEqual([])
})
