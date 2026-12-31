/** An answer goes to its agent only where a second reader says the same of their words. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { isSame, mostly, readsAs, type Heard, type Reading, type Way } from './reads.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

/** A reading that is sure of [is]. */
const reading = (is: number | Way, chance = 0.9): Reading => {
  const rest = (1 - chance) / 5, of = (one: number | Way): number => (one === is ? chance : rest)
  return { options: [of(0), of(1)], ways: { own: of('own'), later: of('later'), over: of('over'), else: of('else') } }
}

describe('the question to the model', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, d = { question: 'Print the new menu tomorrow?', options: ['Yes, print it', 'No, wait with it'], spoken: 'The new menu is done. Print it tomorrow?' }
  let sent: Array<{ messages: Array<{ content: string }> }>, says: Array<{ token: string; logprob: number }>
  beforeEach(() => {
    sent = []
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => { sent.push(JSON.parse(body)); return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: says }] } }] })) })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = (more: Partial<Heard> = {}) => readsAs({ d, since: [], heard: 'sounds good, go for it', ...more }, model, new AbortController().signal)

  it('tells the question, its ways by number and what they said, and what Chief said since', async () => {
    says = [{ token: '1', logprob: -0.1 }]
    await ask()
    expect(sent[0]!.messages[1]!.content).toBe('Chief: "The new menu is done. Print it tomorrow?"\nThey: "sounds good, go for it"\n\nThe question: Print the new menu tomorrow?\n1: Yes, print it\n2: No, wait with it\nown, later, over, else')
    await ask({ since: [{ who: 'They', words: 'Print the thing' }, { who: 'Chief', words: "I couldn't make that out. Once more?" }], advice: "I'd print it." })
    expect(sent[1]!.messages[1]!.content).toMatch(/^Chief: "The new menu is done\. Print it tomorrow\? I'd print it\."\nThey: "Print the thing"\nChief: "I couldn't make that out\. Once more\?"\nThey: "sounds good, go for it"\n\nThe question/)
  })
  it('gives how likely each is of all that it could be', async () => {
    says = [{ token: '1', logprob: Math.log(0.5) }, { token: ' own', logprob: Math.log(0.25) }, { token: 'else', logprob: Math.log(0.05) }, { token: 'The', logprob: Math.log(0.2) }]
    const got = (await ask())!
    expect(got.options[0]).toBeCloseTo(0.625, 5)
    expect(got.ways.own).toBeCloseTo(0.3125, 5)
    expect([mostly(got), isSame(got, 0), isSame(got, 1), isSame(got, 'own'), isSame(got, 'over')]).toEqual([0, true, false, true, false])
  })
  // This model is one of others (outward.ts).
  it('tells no key', async () => {
    says = [{ token: '1', logprob: 0 }]
    await ask({ heard: `use sk-ant-api03-${'Zq7'.repeat(20)}` })
    expect(sent[0]!.messages[1]!.content).not.toContain('Zq7Zq7')
  })
  // The same six yeses had gone nowhere there too: it was left to code's rules (2026-12-31).
  it('a model of their own is asked as well, and the one word it writes is what it reads', async () => {
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => { sent.push(JSON.parse(body)); return new Response(JSON.stringify({ content: [{ type: 'text', text: '1' }] })) })
    const got = await readsAs({ d, since: [], heard: 'sounds good, go for it' }, { ...model, isTheirs: true }, new AbortController().signal)
    expect([sent.length, got && isSame(got, 0)]).toEqual([1, true])
  })
  it('gives nothing where the model told nothing', async () => {
    says = [{ token: 'The', logprob: 0 }]
    expect(await ask()).toBeUndefined()
    vi.stubGlobal('fetch', async () => { throw new Error('gone') })
    expect(await ask()).toBeUndefined()
  })
})

describe('in a talk', () => {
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

  /** Code takes it for the first option by itself. */
  const PRINTS = 'print the new menu tomorrow'
  it('what both read the same goes', async () => {
    reads = async () => reading(0)
    expect(await say(PRINTS)).toMatch(/[Ss]ent|Done|have it/)
    expect([sends(), readOf]).toEqual([['Yes, print it'], [PRINTS]])
  })
  it('one that is not sure of it is said back first', async () => {
    reads = async () => reading(0, 0.4)
    expect(await say(PRINTS)).toMatch(/print it.*\?$/i)
    expect(sends()).toEqual([])
    await say('yes')
    expect(sends()).toEqual(['Yes, print it'])
  })
  /** An idea of Chief's own, before them. */
  const idea = async (): Promise<void> => {
    const { id } = decisions.add({
      kind: 'idea', order: 'Print the new menu.', agent: bakery.id, message: 0, question: 'Shall Bakery print the new menu?', options: ['Yes, do it', 'No, leave it'], facts: ['It is done'], spoken: 'Nobody is on the new menu. Shall I have Bakery print the new menu?',
      pick: 0, yes: 0, no: 1, why: 'It waits.', because: 'It is your bakery.', about: 'The new menu is done.', topic: 'New menu', brought: 'idea',
    })
    talk.line({ touch: 'next', decision: id })
    await devices.until(() => devices.clips.at(-1)!.text.includes('Shall I have Bakery'))
  }
  it.each([['Give it to Garden.', 'own', 0.87], ['Give it to Garden.', 0, 0.6], ['Giao cho Garden đi.', 'own', 0.99]] as const)('"%s" to an idea is a wish of their own to that reader, and the yes to it all the same: it goes to Garden', async (words, is, chance) => {
    await idea()
    reads = async () => reading(is, chance)
    expect(await say(words)).toContain('Garden')
    expect(devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)).toEqual([expect.stringMatching(/^Garden: I said yes to this idea of Chief's: /)])
  })
  it.each(['yes', 'No.', 'Yes, print it', 'wait with it', 'okay'])('a plain answer goes also where the reader gives no word: "%s"', async (words) => {
    reads = async () => undefined
    expect(await say(words)).toMatch(/[Ss]ent|Told|Done|have it/)
    expect(sends()).toHaveLength(1)
  })
  it('and with no word from the second reader it is as before', async () => {
    expect(await say(PRINTS)).toMatch(/[Ss]ent|Done|have it/)
    expect(sends()).toEqual(['Yes, print it'])
  })
  // The second reader takes each of these for a plain yes (measured with the real model): the how in it reaches the agent all the same.
  it.each([
    'yes, but only twenty of them', 'tomorrow at nine', 'on Friday, after lunch', 'print it on the thick paper', 'I need to look at it first', 'print it next week', 'print it on Monday, not on Sunday',
    'yes, for the front room', 'print two of them', 'yes but not the back page',
  ])('the agent has their words, whichever way it goes and whoever takes it for the option: "%s"', async (words) => {
    mind = decides('Yes, print it')
    reads = async () => reading(0, 0.95)
    const said = await say(words)
    if (/\?$/.test(said)) { expect(sends()).toEqual([]); return }
    // Put off, or with the agent: then their words are in it, whole. A "yes" with a "but" has what they said yes to between the two.
    if (decisions.get(menu.id)!.how === 'later') return
    expect(devices.sends).toHaveLength(1)
    expect(devices.sends[0]!.text.toLowerCase()).toMatch(/^yes,? but /.test(words) ? new RegExp(`^yes, print it, ${words.replace(/^yes,? /, '')}`) : new RegExp(words, 'i'))
  })
})
