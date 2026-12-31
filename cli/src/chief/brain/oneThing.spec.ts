/** While something is being talked over, nothing of another agent's comes behind an answer or an order: it comes once that is done (2026-12-31). Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const QUESTION = 'The market sign is ready: should it show a fish or a crab?'
let devices: FakeDevices, decisions: Decisions, talk: Talk, gives: string, tells: string | undefined, tellsNext: string | undefined, bakery: ChiefAgent, isUrgent: boolean, hears: number, dir: string, its: FakeReader, thinksMs: number
/** Chief as it starts, also once more on what it had written down. */
const start = async (): Promise<void> => {
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book, reader: its, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader: its, decisions, devices })
  talk = openTalk({
    book, reader: its, decisions, notes, delivery, devices, log: () => {},
    session: { ask: async () => {
      if (tells) { const message = tells; tells = undefined; await delivery.tell(talk.turn()!, { agents: ['Site'], message, words: talk.turn()!.heard }) }
      if (tellsNext) { const message = tellsNext; tellsNext = undefined; await delivery.tell(talk.turn()!, { agents: ['Garden'], message, words: talk.turn()!.heard }) }
      if (thinksMs) await new Promise((done) => { setTimeout(done, thinksMs) })
      return { text: gives, tokens: 1 }
    }, close: async () => {} },
    whom: async () => 4, isUrgent: () => isUrgent, trace: (step) => step.id ?? `t${++hears}`,
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
}
/** What Bakery asks opens, and Chief comes for it. */
const comes = async (due?: Date): Promise<void> => {
  its.write(bakery, 'agent', QUESTION)
  decisions.add({ kind: 'design', agent: bakery.id, message: 1, question: QUESTION, options: ['A fish', 'A crab'], facts: [], spoken: QUESTION, pick: 0, why: 'x', yes: 0, topic: 'market sign', ...(due && { due: due.toISOString() }) })
  talk.changed(); await pass(25_000)
  expect(devices.clips.at(-1)?.text).toMatch(/market sign/i)
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  devices = new FakeDevices(); gives = '<say></say>'; tells = tellsNext = undefined; isUrgent = false; hears = thinksMs = 0
  dir = folder(); its = new FakeReader()
  bakery = ['Site', 'Garden', 'Bakery'].map((name) => its.add(name))[2]!
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string, answer = ''): Promise<string> => {
  gives = `<say>${answer}</say>`
  const from = devices.clips.length; talk.line({ heard: { id: randomUUID(), text, ms: 2_000 } }); await pass(8_000)
  return devices.clips.slice(from).map((one) => one.text).join(' ')
}
const TURNS = [
  ['How is Garden doing?', '[calm] The map has three rivers by now.'],
  ['Why does that take so long?', '[calm] The river was drawn twice.'],
  ['And the other one?', '[calm] The price list has two pages.'],
] as const

describe('something of theirs is being talked over', () => {
  beforeEach(() => comes())
  it('no answer carries what Chief came for, and it comes once they are done with that', async () => {
    for (const [words, answer] of TURNS) {
      const heard = await say(words, answer)
      expect(heard).toContain(answer.replace('[calm] ', ''))
      expect(heard).not.toMatch(/fish|crab|Bakery/)
    }
    expect(await say('Okay, thanks.')).toContain('a fish or a crab?')
  })
  it.each([false, true])('an order is done with no word of it, and it comes as they take note of that (urgent: %s)', async (urgent) => {
    isUrgent = urgent; tells = 'Draft a lunch invitation for noon.'
    const heard = await say('Tell Site to draft a lunch invitation for noon.')
    expect(devices.sends).toHaveLength(1)
    expect(heard).toMatch(/Site/)
    expect(heard).not.toMatch(/fish|crab|Bakery/)
    expect(await say('Okay, thanks.')).toContain('a fish or a crab?')
  })
  it('what is urgent comes behind no answer either', async () => {
    isUrgent = true
    for (const [words, answer] of TURNS) expect(await say(words, answer)).not.toMatch(/fish|crab|Bakery/)
    expect(await say('How fast do you usually answer?')).toMatch(/^(?:\[\w+\] )?I usually answer in a few seconds\. Looking things up can take longer\.$/)
    expect(await say('What waits?')).toMatch(/fish|market sign/)
  })
  it('what is urgent comes a minute after they fell silent', async () => {
    isUrgent = true
    await say(...TURNS[0])
    talk.line({ over: 'silence' })
    const from = devices.clips.length
    await pass(2 * 60_000)
    expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toMatch(/Bakery|market sign/)
  })
  it('they say no more: it comes again soon after that talk, and does not rest for an hour', async () => {
    await say(...TURNS[0])
    talk.line({ over: 'silence' })
    const from = devices.clips.length
    await pass(11 * 60_000)
    expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toContain('Bakery')
  })
  it('a yes to "Got a minute?" has it said at once', async () => {
    expect(await say('Yes.')).toContain('a fish or a crab?')
  })
})

const ORDER = 'Tell Site to draft a lunch invitation for noon.', MESSAGE = 'Draft a lunch invitation for noon.', ASKS = /a fish or a crab\?/
describe('what Chief came for is not lost behind an order of theirs', () => {
  /** All that was said within [ms]. */
  const within = async (ms: number): Promise<string> => { const from = devices.clips.length; await pass(ms); return devices.clips.slice(from).map((one) => one.text).join(' ') }
  const order = async (): Promise<string> => { tells = MESSAGE; const heard = await say(ORDER); expect(heard).not.toMatch(/fish|crab|market sign/); return heard }
  /** It is 12:00. */
  const at = (hour: number, minute: number): Date => new Date(2026, 11, 29, hour, minute)

  it('the agent did not take the order: they are asked whether to send it again, and nothing else', async () => {
    await comes()
    devices.taking = async () => ({ ok: false, reason: 'It has stopped.' })
    expect(await order()).toMatch(/That did not reach Site\..*Send it again\?$/)
  })
  it('the agent took it after half a minute: one line as it goes, one as it is there, and then it comes', async () => {
    await comes()
    let landed = (_: { ok: boolean }): void => {}
    devices.taking = () => new Promise((done) => { landed = done })
    tells = MESSAGE
    const from = devices.clips.length
    talk.line({ heard: { id: randomUUID(), text: ORDER, ms: 2_000 } }); await pass(32_000)
    landed({ ok: true }); await pass(5_000)
    expect(devices.clips.slice(from).map((one) => one.text)).toEqual([expect.stringMatching(/^[^.]+\.$/), expect.stringMatching(/Site/)])
    expect(await say('Okay, thanks.')).toMatch(ASKS)
  })
  it('they speak into the answer as it is still written: "Sent to Site!" was heard, and the rest never', async () => {
    await comes()
    tells = MESSAGE; thinksMs = 5_000
    talk.line({ heard: { id: randomUUID(), text: `${ORDER} And how is Garden doing?`, ms: 2_000 } }); await pass(3_000)
    expect(devices.sends).toHaveLength(1)
    expect(devices.pieces.at(-1)).toMatchObject({ text: expect.stringMatching(/Site/), more: true })
    thinksMs = 0
    expect(await say('Okay, thanks.')).toMatch(ASKS)
  })
  it('they were asked whose work they mean: it waits behind that answer too', async () => {
    for (const one of its.agents().filter(({ name }) => name !== 'Bakery')) its.write(one, 'person', 'make the button a bit larger please', { state: 'working' })
    await comes()
    expect(await say('Would blue suit it better?', '[curious] Which one, Site or Garden?')).toMatch(/^Which one, /)
    expect(await say('Garden.', '[calm] It is nearly there.')).toMatch(/nearly there\.$/)
    expect(await say('Okay.')).toMatch(ASKS)
  })
  it('two orders, and the second is slow: all that they heard is written down', async () => {
    await comes()
    let landed = (_: { ok: boolean }): void => {}
    const [site] = its.agents()
    devices.taking = ({ agentId }) => (agentId === site!.id ? Promise.resolve({ ok: true }) : new Promise((done) => { landed = done }))
    tells = MESSAGE; tellsNext = 'Water the roses.'
    talk.line({ heard: { id: randomUUID(), text: `${ORDER} And tell Garden to water the roses.` } }); await pass(32_000)
    landed({ ok: true }); await pass(5_000)
    const heard = devices.clips.map((one) => one.text).slice(1).join(' '), kept: string[] = []
    new Book(dir).news('talk', (line) => { const { said, sent } = line as unknown as { said: string; sent?: unknown }; if (sent) kept.push(said) })
    expect(kept).toEqual([heard])
  })
  it.each(['Yes.', 'Yes, go ahead.', 'Sure, go on.'])('a yes to "Got a minute?" after it has it said, and answers nothing: "%s"', async (words) => {
    await comes(); await order()
    expect(await say(words)).toMatch(ASKS)
    expect(devices.sends).toHaveLength(1)
  })
  it('its time is set: it comes a minute after they fell silent', async () => {
    await comes(at(15, 0)); isUrgent = true; await order()
    talk.line({ over: 'silence' })
    expect(await within(50_000)).toBe('')
    expect(await within(70_000)).toMatch(/market sign/)
  })
  it.each(['tap', 'end'] as const)('its time is set, and they end the talk (%s): it comes while there is time to act', async (how) => {
    await comes(at(12, 50)); await order()
    talk.line({ over: how })
    expect(await within(30 * 60_000)).toBe('')
    expect(await within(8 * 60_000)).toMatch(/market sign/)
  })
  it('nor as Chief starts anew after that', async () => {
    await comes(at(12, 50)); await order()
    talk.line({ over: 'tap' }); await pass(1_000)
    await talk.close(); decisions.stop(); await start()
    expect(await within(30 * 60_000)).toBe('')
    expect(await within(8 * 60_000)).toMatch(/market sign/)
  })
  it('its time is up before that minute is: it comes at once', async () => {
    await comes(at(12, 2)); await order()
    await pass(30_000)
    talk.line({ over: 'silence' })
    expect(await within(20_000)).toMatch(/market sign/)
  })
  it('what they heard is not said once more for its time', async () => {
    await comes(at(12, 50)); await order()
    expect(await say('Okay.')).toMatch(ASKS)
    talk.line({ over: 'silence' })
    expect(await within(45 * 60_000)).not.toMatch(/market sign/)
  })
})
