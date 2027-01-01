/** As they come back, what waits for them comes first. What they had asked for and is done is told once that is through, by itself, and is not lost (the product owner, 2027-01-01). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string
let voices: number, whom: (() => Promise<number>) | undefined, /** The computer's microphone is in a call. */ calls = false

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir)): Promise<Talk> => {
  const notes = await openNotes({ book, log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } })
  const session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); return { text: out, tokens: 1, run: { out, ms: 1 } } }), close: async () => {} }
  talk = openTalk({ ...(whom && { whom }), book, reader, decisions, notes, delivery, devices, session, log: () => {}, trace, isUrgent: (d) => d.due !== undefined, isDone: async () => true, isMicHeld: async () => calls })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
  return talk
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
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
  whom = undefined
  mind = () => '<say>[calm] It is fine.</say>'
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const MINUTE = 60_000, iso = (ago = 0): string => new Date(Date.now() - ago).toISOString()
const asks = (of: number, topic: string, one: string, other: string): Decision => {
  const agent = agents[of]!, question = `${one}, or ${other.toLowerCase()}?`
  return decisions.add({ kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', question).n, facts: [], pick: 0, why: 'x', topic, question, spoken: question, options: [one, other] })
}
const two = (): Decision[] => [asks(2, 'Phone prices', 'Keep the old prices', 'Raise them'), asks(3, 'Camp list', 'The torch', 'The sleeping bag')]
const said = (from: number): string => devices.clips.slice(from).map(({ text }) => text.replace(/\[\w+\] ?/g, '')).join(' | ')
/** They went, Docs did what they had typed to it, and they come back [after] that. */
const back = async (waiting: () => Decision[], after = 25 * MINUTE, agent = agents[1]!): Promise<void> => {
  const left = iso()
  reader.goes({ there: false, since: left, lastWord: left, deskAt: left })
  await pass(MINUTE)
  reader.write(agent, 'person', 'Check the poster.', { state: 'working' })
  reader.write(agent, 'agent', 'The poster is ready.', { state: 'idle' })
  await pass(after)
  waiting()
  await pass(MINUTE)
  reader.goes({ there: true, since: iso(), lastWord: left, deskAt: iso(), wentAt: left }); reader.touches()
  await pass(5_000)
}
/** The clip came to its end, and nobody speaks. */
const hears = async (): Promise<void> => { const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(4_000) }
const TWO = "Welcome back. Two things need your attention. First up, Shop's question about phone prices."

describe('what they had asked for and is done', () => {
  it('comes once both that waited are through, by itself and once', async () => {
    await pass(10 * MINUTE); await back(two)
    expect(said(0)).toBe(TWO)
    await hears(); expect(said(0)).toBe(TWO)
    expect(await say('Yes.')).toBe('Keep the old prices, or raise them?')
    await hears()
    const first = devices.clips.length
    await say('Raise them.'); await hears()
    expect(said(first)).toMatch(/Mail asks: the torch, or the sleeping bag\?$/)
    const from = devices.clips.length
    await say('The torch.'); await hears()
    expect(said(from)).toMatch(/Mail.*\| Docs says: The poster is ready\.$/)
    talk.line({ over: 'end' })
    const end = devices.clips.length
    await pass(60 * MINUTE)
    expect(said(end)).not.toMatch(/Docs|poster/)
  })
  it('behind one that waited as well', async () => {
    await pass(10 * MINUTE); await back(() => [asks(2, 'Phone prices', 'Keep the old prices', 'Raise them')])
    expect(said(0)).toBe('Welcome back. Shop has a question about phone prices. Want to hear it?')
    await hears(); await say('Yes.'); await hears(); const from = devices.clips.length
    await say('Raise them.'); await hears()
    expect(said(from)).toMatch(/Shop.*\| Docs says: The poster is ready\.$/)
  })
  it('what came of an order that went through Chief does too', async () => {
    await pass(MINUTE); talk.line({ touch: 'talk' }); await pass(50)
    await say('Tell Docs to check the poster.'); expect(devices.sends).toHaveLength(1); await hears()
    talk.line({ over: 'end' }); await pass(MINUTE)
    const left = iso(), docs = agents[1]!
    reader.write(docs, 'person', devices.sends[0]!.text, { state: 'working' })
    reader.goes({ there: false, since: left, lastWord: left, deskAt: left }); await pass(MINUTE)
    reader.write(docs, 'agent', 'The poster is checked and ready.', { state: 'idle' }); await pass(24 * MINUTE)
    two(); await pass(MINUTE)
    const begins = devices.clips.length
    reader.goes({ there: true, since: iso(), lastWord: left, deskAt: iso(), wentAt: left }); reader.touches(); await pass(5_000)
    expect(said(begins)).toBe(TWO)
    await hears(); await say('Yes.'); await hears(); await say('Raise them.'); await hears()
    const from = devices.clips.length
    await say('The torch.'); await hears()
    expect(said(from)).toMatch(/\| Docs (?:says|is done): .*poster is checked and ready\.$/i)
  })
  it.each([['hours ago', 3 * 60 * MINUTE, 'idle'], ['by an agent that is closed since', 25 * MINUTE, 'gone']] as const)('not where that was %s: only as they ask', async (_, after, state) => {
    await pass(10 * MINUTE)
    await back(() => { if (state === 'gone') reader.write(agents[1]!, 'agent', 'The poster is ready.', { state }); return two() }, after)
    await say('Yes.'); await hears(); await say('Raise them.'); await hears(); await say('The torch.'); await hears()
    talk.line({ over: 'end' }); await pass(10 * MINUTE)
    expect(said(0)).not.toMatch(/Docs|poster/)
  })
  it('"Later." to one of them: not in that talk', async () => {
    await pass(10 * MINUTE); await back(two)
    await say('Yes.'); await hears(); const from = devices.clips.length
    await say('Later.'); await hears(); await pass(20_000)
    expect(said(from)).not.toMatch(/Docs|poster/)
  })
  it('as they ask before that, it is told then, and not once more', async () => {
    await pass(10 * MINUTE); await back(two)
    expect(await say('What did Docs say?')).toBe('Docs says: The poster is ready.')
    const from = devices.clips.length
    await say('Yes.'); await hears(); await say('Raise them.'); await hears(); await say('The torch.'); await hears()
    expect(said(from)).not.toMatch(/Docs|poster/)
  })
  const goesAndComes = async (): Promise<void> => {
    const left = iso(); reader.goes({ there: false, since: left, lastWord: left, deskAt: left }); await pass(20 * MINUTE)
    reader.goes({ there: true, since: iso(), lastWord: left, deskAt: iso(), wentAt: left }); reader.touches(); await pass(5_000)
  }
  it('is kept where they said nothing, went once more, and answer then', async () => {
    await pass(10 * MINUTE); await back(two); await hears(); talk.line({ over: 'silence' }); await pass(MINUTE); await goesAndComes()
    expect(last()).toMatch(/First up/); await hears()
    await say('Yes.'); await hears(); await say('Raise them.'); await hears(); const from = devices.clips.length
    await say('The torch.'); await hears()
    expect(said(from)).toMatch(/\| Docs says: The poster is ready\.$/)
  })
  it('comes by itself where they answered at the keyboard', async () => {
    await pass(10 * MINUTE); await back(two); await hears(); talk.line({ over: 'silence' }); const from = devices.clips.length
    await pass(2 * MINUTE); expect(said(from)).not.toMatch(/Docs/)
    for (const [of, words] of [[2, 'Raise them.'], [3, 'The torch.']] as const) { reader.write(agents[of]!, 'person', words, { state: 'working' }); reader.touches(); await pass(1_000) }
    await pass(3 * MINUTE)
    expect(said(from)).toMatch(/Docs says: The poster is ready\.$/)
  })
  it.each(['silence', 'Not now.'])('is not told while both still wait, after "%s"', async (then) => {
    await pass(10 * MINUTE); await back(two); await hears(); const from = devices.clips.length
    if (then !== 'silence') { await say(then); await hears() }
    talk.line({ over: 'silence' }); await pass(4 * MINUTE)
    expect(said(from)).not.toMatch(/Docs|poster/)
  })
  it('not where they have given that agent something else since', async () => {
    await pass(10 * MINUTE); await back(two); await hears(); await say('Yes.'); await hears(); await say('Raise them.'); await hears()
    reader.write(agents[1]!, 'person', 'The poster is wrong, do it anew.', { state: 'working' })
    const from = devices.clips.length; await say('The torch.'); await hears(); await pass(20_000)
    expect(said(from)).not.toMatch(/Docs|poster/)
  })
  it('"Which ones?" is of the two that wait, and names nobody who is done', async () => {
    await pass(10 * MINUTE)
    await back(() => { reader.write(agents[0]!, 'person', 'Run the tests.', { state: 'working' }); reader.write(agents[0]!, 'harness', 'API Error: 500', { state: 'failed' }); return two() })
    await hears(); expect(await say('Which ones?')).not.toMatch(/Docs/)
  })
  const bothAnswered = async (): Promise<void> => { await say('Yes.'); await hears(); await say('Raise them.'); await hears(); await say('The torch.'); await hears() }
  it('once told, "What did Docs say?" gets what it wrote since, and not that', async () => {
    await pass(10 * MINUTE); await back(two); await hears(); await bothAnswered()
    expect(last()).toBe('Docs says: The poster is ready.')
    reader.write(agents[1]!, 'person', 'Make it blue.', { state: 'working' }); reader.write(agents[1]!, 'agent', 'The poster is blue now.', { state: 'idle' }); await pass(1_000)
    expect(await say('What did Docs say?')).not.toMatch(/poster is ready/)
  })
  it('"What did Docs say?" has it also after a second time away, and then not once more', async () => {
    await pass(10 * MINUTE); await back(two); await hears(); talk.line({ over: 'silence' }); await pass(MINUTE); await goesAndComes(); await hears()
    expect(await say('What did Docs say?')).toBe('Docs says: The poster is ready.')
    await hears(); const from = devices.clips.length
    await bothAnswered()
    expect(said(from)).not.toMatch(/Docs|poster/)
  })
  it('is told after a call of theirs that went on for longer than ten minutes', async () => {
    await pass(10 * MINUTE)
    const left = iso(); reader.goes({ there: false, since: left, lastWord: left, deskAt: left }); await pass(MINUTE)
    reader.write(agents[1]!, 'person', 'Check the poster.', { state: 'working' }); reader.write(agents[1]!, 'agent', 'The poster is ready.', { state: 'idle' })
    await pass(20 * MINUTE); two(); await pass(MINUTE); calls = true
    reader.goes({ there: true, since: iso(), lastWord: left, deskAt: iso(), wentAt: left }); reader.touches(); await pass(12 * MINUTE)
    expect(said(0)).toBe(''); calls = false; reader.touches(); await pass(MINUTE)
    expect(last()).toBe('Two things still need your attention. Keep the old prices, or raise them?'); await hears(); const from = devices.clips.length
    await say('Raise them.'); await hears(); await say('Read me the question of Mail.'); await hears(); await say('The torch.'); await hears()
    expect(said(from)).toMatch(/\| Docs says: The poster is ready\.$/)
  })
  it('that it is done is told where it wrote one thing more since', async () => {
    await pass(10 * MINUTE); await back(two); await hears()
    reader.write(agents[1]!, 'agent', 'The preview is still up.', { state: 'idle' })
    await bothAnswered()
    expect(last()).toBe('Docs is done.')
  })
  it('does not wait for what one of them asks next', async () => {
    await pass(10 * MINUTE); await back(two); await hears(); const from = devices.clips.length
    await say('Yes.'); await hears(); await say('Raise them.'); await hears()
    asks(2, 'The tax', 'Show the tax as well', 'Hide it')
    await say('The torch.'); await hears(); talk.line({ over: 'silence' }); await pass(5 * MINUTE)
    expect(said(from)).toMatch(/Docs says: The poster is ready\./)
  })
  it('of several the newest is said', async () => {
    await pass(10 * MINUTE)
    await back(() => { reader.write(agents[0]!, 'person', 'Use the photo.', { state: 'working' }); reader.write(agents[0]!, 'agent', 'The new photo is on the page.', { state: 'idle' }); return two() })
    await hears(); await bothAnswered()
    expect(last()).toBe('Site says: The new photo is on the page. And one more.')
  })
  it('is told once the time they took to answer made it two hours old', async () => {
    await pass(10 * MINUTE); await back(two, 110 * MINUTE); await hears(); talk.line({ over: 'silence' }); await pass(12 * MINUTE)
    const from = devices.clips.length
    for (const [of, words] of [[2, 'Raise them.'], [3, 'The torch.']] as const) { reader.write(agents[of]!, 'person', words, { state: 'working' }); reader.touches() }
    await pass(MINUTE); talk.line({ over: 'silence' }); await pass(MINUTE); reader.touches(); await pass(MINUTE)
    expect(said(from)).toMatch(/Docs says: The poster is ready\.$/)
  })
  it('an order through Chief that ended as they came is counted once', async () => {
    await pass(MINUTE); talk.line({ touch: 'talk' }); await pass(50)
    await say('Tell Docs to check the poster.'); await hears(); talk.line({ over: 'end' }); await pass(MINUTE)
    const left = iso(), docs = agents[1]!
    reader.write(docs, 'person', devices.sends[0]!.text, { state: 'working' })
    reader.goes({ there: false, since: left, lastWord: left, deskAt: left }); await pass(24 * MINUTE); two(); await pass(MINUTE)
    reader.write(docs, 'agent', 'The poster is checked and ready.', { state: 'idle' }); await pass(1_000)
    reader.goes({ there: true, since: iso(), lastWord: left, deskAt: iso(), wentAt: left }); reader.touches(); await pass(5_000)
    expect(last()).toBe(TWO); await hears(); const from = devices.clips.length
    await bothAnswered()
    expect(said(from)).toMatch(/Docs (?:says|is done): .*ready\.$/); expect(said(from)).not.toMatch(/one more/)
  })
  it('with nothing that waits it is the welcome, as before', async () => {
    await pass(10 * MINUTE); await back(() => [])
    expect(said(0)).toBe('Welcome back. Docs is done. Docs says: The poster is ready.')
  })
  it('an agent that stopped on an error is still told at once', async () => {
    await pass(10 * MINUTE)
    await back(() => { reader.write(agents[0]!, 'person', 'Run the tests.', { state: 'working' }); reader.write(agents[0]!, 'harness', 'API Error: 500', { state: 'failed' }); return two() })
    expect(said(0)).toMatch(/^Welcome back\. Site stopped because of an error\. Two things need your attention\. First up, /)
  })
})
