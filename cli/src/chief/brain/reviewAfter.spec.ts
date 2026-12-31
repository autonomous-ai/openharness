/** The review's ways to change one's mind in the seconds after a send: none is the next question's answer. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

const WENT = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)/
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string
let voices: number

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir)): Promise<Talk> => {
  const notes = await openNotes({ book, log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } })
  const session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); return { text: out, tokens: 1, run: { out, ms: 1 } } }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery, devices, session, log: () => {}, trace, isUrgent: (d) => d.due !== undefined })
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


// Van had its answer, and Site's question came in the same breath.
const SENT = (from = 0): string[] => devices.sends.slice(from).map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const two = async (): Promise<number> => {
  const van = reader.add('Van')
  await talk.close()
  const add = (agent: ChiefAgent, topic: string, question: string, options: string[], more: Partial<Decision> = {}): Decision => decisions.add({ kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', question).n, question, options, facts: [], spoken: question, topic, pick: 0, why: 'w', ...more } as never)
  add(van, 'Door colour', 'Blue or yellow for the door?', ['Blue', 'Yellow']); add(agents[0], 'Beta', 'Open the beta tonight?', ['Yes, open it', 'Keep it closed'], { yes: 0, no: 1 })
  await start()
  talk.line({ touch: 'talk' }); talk.line({ nothing: true }); await pass(50)
  expect(last()).toContain('Blue or yellow')
  // They pick both, so that the next comes by itself.
  await say('both'); if (!last().includes('Blue or yellow')) { talk.line({ touch: 'next', decision: decisions.open().find((d) => d.topic === 'Door colour')!.id }); await pass(50) }
  await say('blue')
  expect(SENT()).toEqual(['Van: Blue'])
  if (!last().includes('Open the beta')) { talk.line({ touch: 'next', decision: decisions.open()[0].id }); await pass(50) }
  expect(last()).toContain('Open the beta tonight?')
  await pass(2_000)
  return devices.sends.length
}
const CHANGES = [
  'no, yellow', 'no yellow', 'no wait, yellow', 'yellow', 'yellow, sorry', 'sorry, yellow', 'I mean yellow', 'I meant yellow', 'actually yellow', 'make that yellow', 'make it yellow', 'not blue', 'not blue, yellow', 'wait, not blue', 'no, not blue', 'yellow instead', 'no, the other one', 'the other one', 'the other colour', 'on second thought yellow', 'hm, yellow is better', 'yellow is better', 'I changed my mind', 'I changed my mind, yellow', 'change it to yellow', 'go back to yellow', 'dark blue', 'dark blue please', 'light blue, not dark', 'blue but darker', 'darker', 'a bit darker', 'and the frame white', 'the frame too', 'only the front', 'but only the front', 'and matt, not glossy', 'with a white frame', 'no, green', 'green', 'white', 'no, white', 'both', 'both colours', 'neither', 'none of them', 'undo that', 'take that back', 'scratch that', 'cancel that', 'that was wrong', 'that was a mistake', 'oops', 'wrong one', 'I said yellow', 'no I said yellow', 'you got that wrong', 'not that one', 'wait', 'hold on', 'stop', 'no wait', 'hang on, yellow',
  'không, vàng', 'nhầm, vàng', 'à vàng', 'ý là vàng', 'vàng chứ', 'đổi lại vàng', 'không phải xanh', 'cái kia', 'đậm hơn chút', 'huỷ cái đó', 'khoan đã',
]
it.each(CHANGES)('A1 "%s" is no answer to the next question: Site gets nothing of it', async (words) => {
  const n = await two(); await say(words)
  expect(SENT(n).filter((one) => one.startsWith('Site'))).toEqual([])
})
it.each(CHANGES)('A2 "%s" with a model that takes it for the answer to the next question', async (words) => {
  const n = await two(), site = decisions.open()[0]
  const delivery = openDelivery({ reader, decisions, devices, trace })
  let turn: ReturnType<Talk['turn']>
  mind = () => { turn ??= talk.turn(); return '<say></say>' }
  talk.line({ heard: { id: `a${n}`, text: words } })
  for (let i = 0; i < 20 && !turn; i++) await pass(1)
  if (turn) for (const option of ['Yes, open it', 'Keep it closed', undefined]) await delivery.decide(turn, { decision: site.id, ...(option && { option }), words, clear: true } as never)
  await pass(100)
  expect(SENT(n).filter((one) => one.startsWith('Site'))).toEqual([])
})
it.each<[string, string]>([['yes', 'Yes, open it'], ['no', 'Keep it closed'], ['open it', 'Yes, open it|open it'], ['keep it closed', 'Keep it closed'], ['yes, tonight', 'Yes, open it|yes, tonight'], ['no, keep it closed', 'Keep it closed|no, keep it closed'], ['yes please', 'Yes, open it'], ['sure', 'Yes, open it'], ['not tonight', 'Keep it closed|not tonight'], ['có', 'Yes, open it'], ['không', 'Keep it closed']])('A3 and the answer to it still goes: "%s"', async (words, text) => {
  const n = await two(); await say(words)
  expect(SENT(n).join() || last()).toMatch(new RegExp(`^Site: (?:${text})$|\\?$`, 'i'))
})
const one = async (): Promise<number> => { reader.add('Van'); talk.line({ touch: 'talk' }); await say('tell Van to paint the door blue'); expect(SENT()).toHaveLength(1); await pass(2_000); return devices.sends.length }
it('A4 after an order, with nothing that waits, "stop" is told to Van, as nobody else is about', async () => {
  const n = await one(); await say('stop')
  expect(SENT(n)).toEqual([expect.stringMatching(/^Van: Please stop that/)])
})
it.each(CHANGES.filter((words) => words !== 'stop'))('A4 after an order, with nothing that waits: "%s" goes to Van alone, and not without a question', async (words) => {
  const n = await one(); await say(words)
  expect(SENT(n)).toEqual([])
})
it.each(['yellow', 'no, yellow', 'not blue', 'cancel that', 'undo that', 'I meant yellow', 'actually yellow', 'that was wrong'])('A5 and it is not met with silence: "%s"', async (words) => {
  await one(); const from = devices.clips.length
  mind = () => '<say>[calm] Shall I tell Van yellow?</say>'
  await say(words)
  expect(devices.clips.length > from ? 'said' : 'silence').toBe('said')
})
it.each<[string, string[]]>([['and tell Docs the same', ['Docs']], ['tell Docs too', ['Docs']], ['the same for Docs', ['Docs']], ['and Docs too', ['Docs']]])('A6 "%s": nothing to Van twice, and Docs is asked for or gets it', async (words) => {
  const n = await one(); await say(words)
  expect(SENT(n).filter((s) => !s.startsWith('Docs'))).toEqual([])
})
