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
describe('another one instead of whom it was to go to', () => {
  const SAID = ['Tell bakery instead.', 'Bakery instead.', 'No, bakery.', 'Let bakery do it.', 'No, tell bakery instead.', 'Have bakery do it instead.', 'Tell bakery, not garden.', 'Ask bakery instead, please.', 'Actually, bakery should do that.']
  it.each(BOTH.flatMap((open) => SAID.flatMap((said) => (['what was open', 'its words', 'nothing'] as const).map((model) => [open, said, model] as const))))('%s open, "%s", the model tells %s: that one gets what was open, and the other nothing', async (open, said, model) => {
    const { tell: [, words] } = await opens(open)
    tells = model === 'nothing' ? [] : [['bakery', model === 'its words' ? 'Instead.' : words]]; writes = model === 'nothing' ? 'All right.' : ''
    const first = await say(said)
    if (open === 'grave') expect([first, went()]).toEqual(['Should I ask bakery to delete the old lists?', []])
    if (!went().length) { expect(first).toMatch(/bakery.*\?$/u); await say('Yes.') }
    await say('Yes.')
    expect(went().map((one) => one.toLowerCase().replace(/\.$/u, ''))).toEqual([`bakery: ${words.toLowerCase().replace(/\.$/u, '')}`])
  })
  it.each(BOTH.flatMap((open) => ['Tell bakery too.', 'Tell bakery as well.', 'Also tell bakery.'].map((said) => [open, said] as const)))('%s open, "%s": both are asked about in one, and one yes is for both', async (open, said) => {
    const { tell: [, words] } = await opens(open)
    tells = [['bakery', words]]
    expect([await say(said), went()]).toEqual([expect.stringMatching(/^Both, |garden and bakery.*\?$/u), []])
    await say('Yes.')
    expect(went().map((one) => one.toLowerCase().replace(/\.$/u, ''))).toEqual(['bakery', 'garden'].map((one) => `${one}: ${words.toLowerCase().replace(/\.$/u, '')}`))
  })
})
describe('what was open is asked once', () => {
  /** How often the delete, or the towels, reached each of them. */
  const had = (to: string): number => went().filter((one) => one.startsWith(`${to}:`) && /old lists|nine towels/iu.test(one)).length
  it.each(BOTH.flatMap((open) => ['Tell garden to paint the door.', 'Garden, paint the door.', 'Tell garden that Dana wants it.', 'Ask garden how the map is going.'].map((said) => [open, said] as const)))('%s open, "%s", and the model writes both in one: it went with that, and does not come again', async (open, said) => {
    const { tell: [, words] } = await opens(open)
    tells = [['garden', `${words} Paint the door.`]]
    let heard = await say(said)
    for (let n = 0; n < 3 && heard.endsWith('?'); n++) heard = await say('Yes.')
    expect([had('garden'), heard.endsWith('?')]).toEqual([1, false])
  })
  it.each(BOTH.flatMap((open) => [['Tell bakery to paint the door.', 'bakery'], ['Tell garden and bakery to paint the door.', 'garden,bakery']].map(([said, to]) => [open, said!, to!] as const)))('%s open, "%s": another one never gets it, whatever the model writes', async (open, said, to) => {
    const { tell: [, words] } = await opens(open)
    tells = [[to, `${words} Paint the door.`]]
    let heard = await say(said)
    for (let n = 0; n < 3 && heard.endsWith('?'); n++) heard = await say('Yes.')
    expect([had('bakery'), had('garden'), went().filter((one) => /bakery: paint the door/iu.test(one)).length]).toEqual([0, 1, 1])
  })
})
describe('what was open goes by a yes alone', () => {
  it.each(['Tell garden to paint the door.', 'No, tell garden to paint the door.', 'Actually, tell garden to paint the door.'])('"%s", and the model writes both in one: only what they ordered goes', async (said) => {
    await opens('everyday')
    tells = [['garden', 'Wash nine towels. Paint the door.']]
    const heard = await say(said)
    expect([went(), heard.endsWith('?')]).toEqual([['garden: Paint the door.'], said.startsWith('Tell')])
  })
  it('nor does another one get it, beside a yes', async () => {
    await opens('everyday')
    tells = [['bakery', 'Wash nine towels. Paint the door.']]
    await say('Yes, and tell bakery to paint the door.')
    expect(went()).toEqual(['bakery: Paint the door.', 'garden: Wash nine towels.'])
  })
})
describe('a limit told to the one that is to delete is a limit of that delete', () => {
  const LIMITS: Array<[string, string]> = [
    ['Tell garden to skip the invoices.', 'Skip the invoices.'], ['Garden, skip the invoices.', 'Skip the invoices.'], ['Tell garden everything but the invoices.', 'Everything but the invoices.'], ['Tell garden to leave out the invoices.', 'Leave out the invoices.'], ['Tell garden to make a copy first.', 'Make a copy first.'],
    ['Tell garden to ask Dana first.', 'Ask Dana first.'], ['Tell garden to wait for my word.', 'Wait for my word.'], ['Tell garden to keep the newest.', 'Keep the newest.'], ['Tell garden not to touch the invoices.', "Don't touch the invoices."], ['Tell garden the invoices stay.', 'The invoices stay.'], ['Tell garden only the ones from May.', 'Only the ones from May.'],
  ]
  it.each(LIMITS.flatMap(([said, words]) => (['right', 'joined', 'old', 'nothing'] as const).map((model) => [said, model, words] as const)))('"%s", the model %s: one question has both, and one yes ends it', async (said, model, words) => {
    await opens('grave')
    tells = model === 'nothing' ? [] : [['garden', model === 'right' ? words : model === 'old' ? 'Delete the old lists.' : `Delete the old lists. ${words}`]]; writes = model === 'nothing' ? 'All right.' : ''
    const asked = await say(said), before = went(), key = words.toLowerCase().replace(/^don't |\.$/gu, ''), then = await say('Yes.')
    expect([asked.toLowerCase(), before, then.endsWith('?')]).toEqual([expect.stringMatching(new RegExp(`^should i ask garden to delete the old lists.*${key}\\?$`, 'u')), [], false])
    await say('Yes.')
    expect(went().map((one) => one.toLowerCase())).toEqual([expect.stringMatching(new RegExp(`^garden: delete the old lists.*${key}\\.?$`, 'u'))])
  })
})
