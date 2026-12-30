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
  const ask = (more: Partial<Heard> = {}) => readsAs({ d, before: d.spoken, heard: 'sounds good, go for it', ...more }, model, new AbortController().signal)

  it('tells the question, its ways by number and what they said, and what Chief said since', async () => {
    says = [{ token: '1', logprob: -0.1 }]
    await ask()
    expect(sent[0]!.messages[1]!.content).toBe('The question: Print the new menu tomorrow?\nThe ways to answer it:\n1: Yes, print it\n2: No, wait with it\nThey heard it as: "The new menu is done. Print it tomorrow?"\nThey said: "sounds good, go for it"')
    await ask({ before: "I couldn't make that out. Once more?" })
    expect(sent[1]!.messages[1]!.content).toContain('\nChief said last: "I couldn\'t make that out. Once more?"\nThey said:')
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
    expect(await say(PRINTS)).toMatch(/Sent|Done|have it/)
    expect([sends(), readOf]).toEqual([['Yes, print it'], [PRINTS]])
  })
  it.each([
    ['a remark', 'else', /^Shall I tell Bakery: print the new menu tomorrow\?$/], ['the other way', 1, /^Print it, or wait with it\?$/], ['time for it', 'later', /^Shall I bring it up again later\?$/],
    ['not needed', 'over', /need that one any more\?$/], ['a way of their own', 'own', /^Shall I tell Bakery: print the new menu tomorrow\?$/],
  ] as const)('what the second takes for %s does not: they are asked, by code or with a model that would send it', async (_, is, said) => {
    reads = async () => reading(is)
    expect(await say(PRINTS)).toMatch(said)
    expect(sends()).toEqual([])
    expect(decisions.get(menu.id)!.how).toBeUndefined()
    // There their own words are what goes, and those turn nothing round.
    const isTheirs = is === 'own' || is === 1
    mind = decides('Yes, print it')
    talk.line({ touch: 'next', decision: menu.id })
    await devices.until(() => devices.clips.at(-1)!.text.includes('Print it tomorrow'))
    expect(await say('both proofs were read, so print it on Friday')).toMatch(isTheirs ? /Sent|Done|have it/ : /\?$/)
    expect(sends()).toEqual(isTheirs ? ['both proofs were read, so print it on Friday'] : [])
  })
  it('one that is not sure of it is said back first', async () => {
    reads = async () => reading(0, 0.4)
    expect(await say(PRINTS)).toMatch(/print it.*\?$/i)
    expect(sends()).toEqual([])
    await say('yes')
    expect(sends()).toEqual(['Yes, print it'])
  })
  it('and their yes to what they are asked then sends it, with no reader asked once more', async () => {
    reads = async () => reading('else')
    await say(PRINTS)
    const n = readOf.length
    expect(await say('yes')).toMatch(/Sent|Done|have it/)
    expect([sends(), readOf.length]).toEqual([[PRINTS], n])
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
    expect(devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)).toEqual(['Garden: Print the new menu.'])
  })
  it.each(['else', 'later', 1] as const)('and where it reads something else in it, Chief asks whether Garden is to have it, and not Bakery: %s', async (is) => {
    await idea()
    reads = async () => reading(is)
    expect(await say('Give it to Garden.')).toBe('Shall I give it to Garden?')
    expect(sends()).toEqual([])
    await say('yes')
    expect(devices.sends.map(({ agentId }) => reader.agent(agentId)!.name)).toEqual(['Garden'])
  })
  it('nor what code alone took for handing it over, or for letting go of it', async () => {
    reads = async () => reading('else')
    expect(await say("that's Mia's call")).toMatch(/^Shall I tell Bakery: that's Mia's call\?$/)
    expect(sends()).toEqual([])
    await say('no')
    expect(await say('we do not need that any more')).toMatch(/need that one any more\?$/)
    expect(sends()).toEqual([])
    expect(decisions.get(menu.id)!.how).toBeUndefined()
  })
  it.each(['yes', 'No.', 'Yes, print it', 'wait with it', 'okay'])('a plain answer waits for nobody: "%s"', async (words) => {
    reads = () => new Promise(() => {})
    expect(await say(words)).toMatch(/Sent|Done|have it/)
    expect(sends()).toHaveLength(1)
  })
  it('their own words go whichever way they are read, as the agent reads them itself', async () => {
    mind = decides()
    reads = async () => reading(0, 0.6)
    await say('print it on the thick paper, and only twenty of the new menu')
    expect(sends()).toEqual(['print it on the thick paper, and only twenty of the new menu'])
  })
  it('and with no word from the second reader it is as before', async () => {
    expect(await say(PRINTS)).toMatch(/Sent|Done|have it/)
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
    // Put off, or with the agent: then their words are in it, whole.
    if (decisions.get(menu.id)!.how === 'later') return
    expect(devices.sends).toHaveLength(1)
    expect(devices.sends[0]!.text.toLowerCase()).toContain(words.toLowerCase())
  })
})
