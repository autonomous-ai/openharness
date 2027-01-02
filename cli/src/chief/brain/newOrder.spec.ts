/** An order of its own, said while another waits for their yes: it is no answer to that one, which stays open and is asked again behind it. Made-up sentences. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import { openNotes } from './notes.js'
import type { AskOptions, Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

type Tell = [to: string, message: string]
/** How a judge does: in time, late, failed, or not sure; that it is open, for later or not to be told now; or in time for itself, and long after the other. */
type Judge = 'so' | 'late' | 'failed' | 'unsure' | 'open' | 'later' | 'hold' | 'slow'
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, voices: number, clock: number, tells: Tell[], writes: string, others: string[], isApart: boolean, isBorne: boolean, isRead: boolean, judge: (message: string) => Judge
beforeEach(async () => {
  clock = Date.now(); voices = 0; tells = []; writes = ''; others = []; isApart = false; isBorne = false; isRead = true; judge = () => 'so'
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  for (const name of ['garden', 'bakery', 'harbor', 'docs']) reader.add(name)
  // Others of those names ran once, as on any computer: a new one takes the name of one that was closed.
  for (const name of ['garden', 'bakery', 'harbor', 'docs', 'garden']) reader.add(name, { id: `${name}-closed-${voices++}`, state: 'gone' })
  voices = 0
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({
    reader, decisions, devices, lasts: async ({ chosen }) => /publish|delete|\bpay\b|đăng|xóa/iu.test(chosen), settles: async ({ message = '' }) => { const how = judge(message); return how === 'unsure' || how === 'open' || how === 'later' || how === 'hold' ? how : 'send' },
    fits: async ({ message }) => { const how = judge(message); if (how === 'failed') throw new Error('down'); if (how === 'slow') await new Promise((done) => setTimeout(done, 150)); return how === 'late' ? undefined : 'so' },
  })
  const ask = async (_: string, options?: AskOptions): Promise<{ text: string; tokens: number }> => {
    const all = tells, text = writes
    tells = []; writes = ''
    for (const some of isApart ? all.map((one) => [one]) : all.length ? [all] : []) {
      const calls: Calls = { all: [...some.map(([to, message]) => ({ name: 'tell', input: { agents: to.split(','), message } })), ...others.map((name) => ({ name, input: {} }))], whole: Promise.resolve(), begun: 0 }
      options?.onCalls?.(calls)
      for (const [to, message] of some) { calls.begun++; await delivery.tell(talk.turn(), { agents: to.split(','), message, words: talk.turn()!.heard }); calls.over = (calls.over ?? 0) + 1; calls.onOver?.() }
    }
    return { text: `<say>${text}</say>`, tokens: 1 }
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, limits: { word: 4_000, known: 10_000, looks: 8_000, answer: 25_000, judged: 5_000, quick: 60, still: 6_000 }, log: () => {}, now, whom: async () => 4, session: { ask, close: async () => {} }, bears: async ({ sentences }) => (isBorne ? [...sentences] : undefined), reads: async ({ d }) => (isRead ? { options: d.options.map(() => 0), ways: { own: 0.58, later: 0, over: 0, else: 0.42 } } : undefined) })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
/** What was asked goes as it was read back, its first letter small. */
const went = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!.replace(/^wash nine towels$/u, 'Wash nine towels.')}`).sort()

/** What is open: an order of theirs that no judge was sure of, and one that cannot be taken back. */
const OPEN = {
  everyday: { said: 'Garden could wash nine towels.', tell: ['garden', 'Wash nine towels.'] as Tell, asked: 'Shall I tell garden: wash nine towels?', went: 'garden: Wash nine towels.', then: 'Should I ask garden to wash nine towels?' },
  grave: { said: 'Tell garden to delete the old lists.', tell: ['garden', 'Delete the old lists.'] as Tell, asked: 'Should I ask garden to delete the old lists?', went: 'garden: Delete the old lists.', then: 'Should I ask garden to delete the old lists?' },
}
const opens = async (which: keyof typeof OPEN): Promise<typeof OPEN[keyof typeof OPEN]> => {
  const one = OPEN[which]
  tells = [one.tell]; judge = () => (which === 'everyday' ? 'unsure' : 'so')
  expect(await say(one.said)).toBe(one.asked)
  judge = () => 'so'
  return one
}
const BOTH = ['everyday', 'grave'] as const
const MENUS = 'Twenty menus, not twelve.'
/** What they say, what the model calls, and what is told. */
const GOES: Array<[said: string, calls: Tell[], told: string, went: string]> = [
  ['Tell garden twenty menus, not twelve.', [['garden', MENUS]], 'Told garden: twenty menus, not twelve.', `garden: ${MENUS}`],
  ['Tell garden to print twenty menus.', [['garden', 'Print twenty menus.']], 'Told garden: print twenty menus.', 'garden: Print twenty menus.'],
  ['Garden, print twenty menus.', [['garden', 'Print twenty menus.']], 'Told garden: print twenty menus.', 'garden: Print twenty menus.'],
  ["Tell garden we don't need the menus.", [['garden', "We don't need the menus."]], "Told garden: we don't need the menus.", "garden: We don't need the menus."],
  ['Can you tell garden to print twenty menus?', [['garden', 'Print twenty menus.']], 'Told garden: print twenty menus.', 'garden: Print twenty menus.'],
  ['Tell bakery twenty menus, not twelve.', [['bakery', MENUS]], 'Told bakery: twenty menus, not twelve.', `bakery: ${MENUS}`],
  ['Bakery, print twenty menus.', [['bakery', 'Print twenty menus.']], 'Told bakery: print twenty menus.', 'bakery: Print twenty menus.'],
]
describe('an order of its own is no answer to the one that waits for a yes', () => {
  it.each(BOTH.flatMap((open) => GOES.map((row) => [open, ...row] as const)))('%s open, "%s": it goes, and the open one is asked again', async (open, said, calls, told, goes) => {
    const one = await opens(open)
    tells = [...calls]
    expect(await say(said)).toBe(`${told} ${one.asked}`)
    expect(went()).toEqual([goes])
    expect(await say('Yes.')).toContain('Told garden')
    expect(went()).toEqual([goes, one.went].sort())
  })
  it.each(BOTH)('%s open: a no to what is asked again sends nothing more', async (open) => {
    await opens(open)
    tells = [['garden', MENUS]]
    await say('Tell garden twenty menus, not twelve.')
    await say('No.')
    expect(went()).toEqual([`garden: ${MENUS}`])
  })
  it.each(BOTH.flatMap((open) => [['garden'], ['bakery']].map(([name]) => [open, name!] as const)))('%s open, and the model calls the open one for an order to %s, or nothing: what was open does not go', async (open, name) => {
    for (const calls of [[OPEN[open].tell], []]) {
      const one = await opens(open)
      tells = [...calls]
      const heard = await say(`Tell ${name} twenty menus, not twelve.`)
      expect(went()).toEqual([])
      expect(heard).toBe(`Nothing went to ${name} yet. Should I tell ${name}, ‘twenty menus, not twelve’?`)
      const next = await say('Yes.')
      expect(went()).toEqual([`${name}: ${MENUS}`])
      expect(next).toBe(`Told ${name}: twenty menus, not twelve. ${one.then}`)
      await say('No.')
      devices.sends.splice(0)
    }
  })
  it.each(BOTH)('%s open, and the new one cannot be taken back: it is read back, and the open one behind its yes', async (open) => {
    const one = await opens(open)
    tells = [['bakery', 'Delete the menus.']]
    expect(await say('Tell bakery to delete the menus.')).toBe('Should I ask bakery to delete the menus?')
    expect(went()).toEqual([])
    expect(await say('Yes.')).toBe(`Told bakery: delete the menus. ${one.then}`)
    await say('Yes.')
    expect(went()).toEqual(['bakery: Delete the menus.', one.went].sort())
  })
  it('is a yes or a change where it speaks of what is open', async () => {
    await opens('everyday')
    await say('Tell garden to go ahead.')
    expect(went()).toEqual(['garden: Wash nine towels.'])
    devices.sends.splice(0)
    await opens('everyday')
    tells = [['garden', 'Eight towels, not nine.']]
    expect(await say('Tell garden eight towels, not nine.')).not.toContain('wash nine towels?')
  })
  it.each(['No, tell garden twenty menus, not twelve.', 'Actually, tell garden twenty menus, not twelve.', 'Wait, tell garden twenty menus, not twelve.'])('"%s" takes its place: the open one goes nowhere', async (said) => {
    await opens('everyday')
    tells = [['garden', MENUS]]
    await say(said)
    expect(went()).toEqual([`garden: ${MENUS}`])
  })
})
