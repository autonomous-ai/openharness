import { readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEYS } from '../listen/testing/keys.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Presence, Step, Trace } from '../types.js'
import { isIdea } from './check.js'
import { openDecisions, type Decisions } from './decisions.js'
import { isSame, openIdeas, readIdeas, unheardIn, type IdeaMind, type IdeasOptions, KINDS, TONE, isNew } from './ideas.js'
import { LookFailed } from './reason.js'
import { SessionFailed } from './session.js'
import { FakeReader, folder } from './testing/fakes.js'

const START = new Date(2026, 11, 30, 9, 0).getTime(), MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const slow = {
  kind: 'trouble', seen: 'The checkout loses an order when the card is slow; Checkout wrote so at 08:40.', from: [{ agent: 'Checkout', quote: 'an order is lost when the card takes longer than ten seconds' }], agent: 'Checkout',
  order: 'End that an order is lost when the card is slow. At the end a slow card gives one order, paid once.', topic: 'the lost orders', spoken: 'The shop loses orders when the card is slow, and nobody is on it. Shall I ask Checkout to end that today?',
  because: 'Each of them is somebody who wanted to buy.', about: 'A slow card makes the shop forget what was in the basket. After this it waits for the card.',
}
const menu = { ...slow, kind: 'forgotten', seen: 'The person asked for the menu in Vietnamese on Monday.', from: [], agent: 'Menu', order: 'Put the menu into Vietnamese.', topic: 'the Vietnamese menu', spoken: 'You wanted the menu in Vietnamese on Monday, and it was never begun. Shall I give it to Menu?', because: undefined, about: undefined }
const good = { true: true, is: 'Checkout wrote at 08:40 that it is so.', taken: false, by: '', same: true, more: '' }

let reader: FakeReader, decisions: Decisions, dir: string, checkout: ChiefAgent
/** [asked]: what it was told at the beginning of each round. [then]: what it was asked after it had thought. */
/** A Pro is plugged in at one of their computers. */
let isPlugged: boolean
let steps: Step[], logged: string[], asked: string[], then: string[], mayLook: number[], held: string[], minds: Array<{ closed: boolean }>
/** What the mind of its own answers; and what is said of each when it is held against what was written. */
let thinks: (asked: string) => object[] | string | Error, says: (text: string, nth: number) => object | string | Error

const FREELY = 'Step one: think freely, from these notes alone, and write down ten ideas as plain lines.'
const open = async (wished?: number, more: Partial<IdeasOptions> = {}): Promise<IdeaMind> => {
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'qwen', log: () => {} })
  return openIdeas({
    folder: dir, reader, decisions, notes: { page: () => '## Shop\n- It sells (30 Dec 08:00)\n', rules: () => ['Nothing goes out on a Friday'] }, log: (line) => logged.push(line), timed: false, wished, isPlugged: () => isPlugged, ...more,
    trace: (({ id, ...more }) => { const step = steps.find((one) => one.id === id); if (step) return Object.assign(step, more).id; steps.push({ ...more as Omit<Step, 'id' | 'at'>, id: `s${steps.length + 1}`, at: '' }); return steps.at(-1)!.id }) as Trace,
    looks: (most) => mayLook.push(most),
    open: () => {
      const mind = { closed: false }
      minds.push(mind)
      return { ask: async (text) => { if (text.endsWith(FREELY)) { asked.push(text); return { text: 'They want the shop to sell more. One: end the lost orders. Two: a menu in Vietnamese.', tokens: 1 } } then.push(text); const all = thinks(text); if (all instanceof Error) throw all; return { text: typeof all === 'string' ? all : JSON.stringify({ ideas: all }), tokens: 1 } }, close: async () => { mind.closed = true } }
    },
    ask: { idea: async (text) => { held.push(text); const of = says(text, held.length); if (of instanceof Error) throw of; return { text: typeof of === 'string' ? of : JSON.stringify(of), ms: 1 } } },
  })
}
const look = async (ideas: IdeaMind, later = 0): Promise<Decision | undefined> => {
  vi.setSystemTime(Date.now() + later)
  reader.is = { ...reader.is, lastWord: new Date().toISOString() }
  ideas.look()
  await ideas.done()
  return decisions.open().find(isIdea)
}
/** They said yes (0) or no (1) to the one that waits. */
const answered = (call: 0 | 1): void => { const [d] = decisions.open(); decisions.called(d!.id, { call, words: call ? 'No.' : 'Yes.', sent: [{ agent: d!.agent, ok: true }] }) }
const kept = (): { at: string; ready: object[]; dropped: Array<{ said: string; why: string }> } => JSON.parse(readFileSync(join(dir, 'ideas.json'), 'utf8'))

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ['Date'] })
  dir = folder()
  reader = new FakeReader()
  checkout = reader.add('Checkout')
  reader.add('Menu')
  // As much as one or two days of work leave behind.
  for (let i = 0; i < 40; i++) reader.write(checkout, 'person', `Please make the ${i}th part of the shop as good as the first one, ${'and tell me what the people who buy there get out of it, '.repeat(3)}`)
  reader.write(checkout, 'agent', 'The page is done. By the way, an order is lost when the card takes longer than ten seconds; I did not touch that.')
  isPlugged = true
  steps = []; logged = []; asked = []; then = []; mayLook = []; held = []; minds = []
  thinks = () => [slow]
  says = () => good
})
afterEach(() => {
  decisions.stop()
  vi.useRealTimers()
})

describe('what Chief thinks up by itself', () => {
  it('is brought as a decision that sends its order on a yes, once three have found it true and in nobody\'s hands', async () => {
    const d = await look(await open())
    expect(d).toMatchObject({
      kind: 'idea', agent: checkout.id, message: 0, order: slow.order, spoken: slow.spoken, question: 'Shall I ask Checkout to end that today?', options: ['Yes, do it', 'No, leave it'], yes: 0, no: 1, pick: 0, tone: 'concerned', topic: 'Lost orders',
      because: slow.because, about: slow.about, facts: [`What did you see? ${slow.seen}`, 'How does it stand now? Checkout wrote at 08:40 that it is so.'],
    })
    // A mind of its own for one round, which is told what Think keeps and what the person wrote, and of each agent one line: never the conversations.
    // It thinks first, and only then looks up and writes down.
    expect(mayLook).toEqual([0, 14])
    expect(then).toEqual(['Step two: make sure of the best, and write them down as the JSON object.'])
    expect(minds).toEqual([{ closed: true }])
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('- Nothing goes out on a Friday')
    expect(asked[0]).toContain('- It sells (30 Dec 08:00)')
    expect(asked[0]).toContain('| 30 Dec 09:00, to Checkout: Please make the 39th part')
    expect(asked[0]).toContain('- Checkout · finished its turn, waits, 0 min · on Mac 1\n  | The page is done.')
    expect(held).toHaveLength(3)
    expect(held[0]).toContain('| 30 Dec 09:00, Checkout: The page is done. By the way, an order is lost when the card')
    expect(steps.map(({ title }) => title)).toEqual(['Ideas: Lost orders', 'Worth bringing: Lost orders', `An idea of its own, ${d!.id}: Lost orders`])
    if (process.platform !== 'win32') expect(statSync(join(dir, 'ideas.json')).mode & 0o777).toBe(0o600)
  })

  it('is told no key, no code and a few sentences of a message, the question of one that asks whole', async () => {
    const written = KEYS.map(([name, key]) => ({ name, key, line: `${name} is set with ${key} for the cart and the menu, both of them.` }))
    for (const { line } of written) reader.write(checkout, 'person', line)
    reader.write(checkout, 'other', `Use this:\n\`\`\`sh\nexport CART_TOKEN=${KEYS[0]![1]}\n\`\`\``)
    reader.write(checkout, 'agent', `The total:\n    const total = items.reduce((a, b) => a + b, 0);\n    return total;\n${'The cart keeps what was put in it. '.repeat(20)}Shall I ship the cart?`)
    await look(await open())
    const told = asked[0]!.split('\n')
    expect(written.filter(({ name, key }) => told.find((line) => line.includes(`${name} is set with`))?.includes(key.slice(-12))).map(({ name }) => name)).toEqual([])
    expect(asked[0]).not.toMatch(/reduce|CART_TOKEN/)
    expect(asked[0]).toMatch(/\n {2}\| .*Shall I ship the cart\?\n/)
  })

  it.each([
    ['one of three finds that it is not so', (nth: number) => (nth === 2 ? { ...good, true: false, is: 'Mended at 08:55.' } : good), 'it is not so: Mended at 08:55.'],
    ['one of three finds somebody on it', (nth: number) => (nth === 3 ? { ...good, taken: true, by: 'Checkout: "I end it next."' } : good), 'it is in somebody\'s hands: Checkout: "I end it next."'],
    ['two of three find its agent asked for what they do not hear', (nth: number) => (nth !== 2 ? { ...good, same: false, more: 'a new page for refunds' } : good), 'its agent would be asked for more than they hear: a new page for refunds'],
  ])('is not brought where %s, and it does not think of that one again', async (_, vote, why) => {
    says = (__, nth) => vote(nth)
    const ideas = await open()
    expect(await look(ideas)).toBeUndefined()
    expect(kept().dropped).toEqual([expect.objectContaining({ said: slow.spoken, why })])
    await look(ideas, DAY)
    expect(asked[1]).toContain(`why it was not brought:\n- ${slow.spoken} But: ${why}`)
  })

  it('is brought one at a time, the best first, and the next is there when they ask', async () => {
    thinks = () => [slow, menu]
    const ideas = await open(), first = await look(ideas)
    expect(first?.topic).toBe('Lost orders')
    expect(await ideas.next()).toBe(decisions.get(first!.id))
    expect(await look(ideas, 5 * MINUTE)).toMatchObject({ id: first!.id })
    answered(0)
    expect(decisions.open()).toEqual([])
    const second = await ideas.next()
    expect(second).toMatchObject({ topic: 'Vietnamese menu', order: menu.order })
    expect(second).not.toHaveProperty('because')
    answered(1)
    // None is ready: it thinks at once, and what it finds is brought as soon as it is there.
    vi.setSystemTime(Date.now() + 20 * MINUTE)
    thinks = () => [{ ...slow, topic: 'the squeaking door', spoken: 'The door squeaks. Shall I ask Checkout to oil it?' }]
    expect(await ideas.next()).toBeUndefined()
    await ideas.done()
    expect(decisions.open().map(({ topic }) => topic)).toEqual(['Squeaking door'])
    // Asked again and again it does not begin anew each time.
    answered(1)
    expect(await ideas.next()).toBeUndefined()
    await ideas.done()
    expect(asked).toHaveLength(2)
  })

  it('is thought of as soon as it may be where they asked too soon after the last round, and they can be told when that is', async () => {
    thinks = () => []
    const ideas = await open()
    expect(await look(ideas)).toBeUndefined()
    vi.setSystemTime(START + 5 * MINUTE)
    expect(await ideas.next()).toBeUndefined()
    expect(ideas.when()).toBe(START + 15 * MINUTE)
    await ideas.done()
    thinks = () => [slow]
    expect(await look(ideas, 9 * MINUTE)).toBeUndefined()
    expect(asked).toHaveLength(1)
    expect((await look(ideas, MINUTE))?.topic).toBe('Lost orders')
    expect(asked).toHaveLength(2)
    // That was what they had asked for: the next comes in its own time.
    answered(0)
    expect(await look(ideas, 20 * MINUTE)).toBeUndefined()
    expect(asked).toHaveLength(2)
  })

  it('is being thought of while they ask: no other time is named', async () => {
    const ideas = await open()
    let when: number | undefined = 0
    thinks = () => { vi.setSystemTime(Date.now() + MINUTE); void ideas.next(); when = ideas.when(); vi.setSystemTime(Date.now() + MINUTE); return [] }
    await look(ideas)
    expect(when).toBeUndefined()
    await look(ideas, 20 * MINUTE)
    expect(asked).toHaveLength(1)
  })

  it('is thought of for one who asked while the model was down, half an hour after that', async () => {
    decisions?.stop()
    thinks = () => new SessionFailed('model')
    const ideas = await open()
    expect(await ideas.next()).toBeUndefined()
    await ideas.done()
    expect(ideas.when()).toBe(START + 30 * MINUTE)
    thinks = () => [slow]
    expect(await look(ideas, 29 * MINUTE)).toBeUndefined()
    expect((await look(ideas, MINUTE))?.topic).toBe('Lost orders')
  })

  it('is thought of at once where they asked for one at another computer, unless a round was begun since, or that is long ago', async () => {
    thinks = () => []
    const ideas = await open()
    ideas.wish(START - 3 * HOUR)
    await ideas.done()
    expect(asked).toHaveLength(0)
    ideas.wish(START)
    await ideas.done()
    expect(asked).toHaveLength(1)
    vi.setSystemTime(START + 20 * MINUTE)
    ideas.wish(START)
    await ideas.done()
    expect(asked).toHaveLength(1)
    ideas.wish(START + 16 * MINUTE)
    await ideas.done()
    expect(asked).toHaveLength(2)
  })

  it('is thought of once for one who asked at a computer whose clock is ahead', async () => {
    thinks = () => []
    const ideas = await open()
    await look(ideas)
    vi.setSystemTime(START + 20 * MINUTE)
    ideas.wish(START + 2 * HOUR)
    await ideas.done()
    expect(asked).toHaveLength(2)
    await look(ideas, 20 * MINUTE)
    expect(asked).toHaveLength(2)
  })

  it('is the one that is ready where they asked for one at another computer: no round is paid for', async () => {
    thinks = () => [slow, menu]
    const ideas = await open()
    await look(ideas)
    answered(0)
    vi.setSystemTime(START + 20 * MINUTE)
    ideas.wish(Date.now())
    await ideas.done()
    expect(decisions.open().map(({ topic }) => topic)).toEqual(['Vietnamese menu'])
    expect(asked).toHaveLength(1)
  })

  it('is thought of after all where a restart cut off the round they had asked for, a quarter of an hour after that had begun', async () => {
    let ideas = await open(), closed: Promise<void> | undefined
    thinks = () => { closed = ideas.close(); return new SessionFailed('cancelled') }
    expect(await ideas.next()).toBeUndefined()
    await ideas.done()
    await closed
    thinks = () => [slow]
    decisions.stop()
    ideas = await open(START)
    expect(await look(ideas, 14 * MINUTE)).toBeUndefined()
    expect(asked).toHaveLength(1)
    expect((await look(ideas, MINUTE))?.topic).toBe('Lost orders')
    expect(asked).toHaveLength(2)
  })

  it('is one that was thought up already and not held against anything yet, before another round is paid for', async () => {
    let ideas = await open(), closed: Promise<void> | undefined
    says = () => { closed = ideas.close(); return new LookFailed('cancelled') }
    await look(ideas)
    await closed
    says = () => good
    decisions.stop()
    vi.setSystemTime(START + 2 * MINUTE)
    ideas = await open()
    await ideas.next()
    await ideas.done()
    expect((await look(ideas, 13 * MINUTE))?.topic).toBe('Lost orders')
    expect(asked).toHaveLength(1)
  })

  it('is thought of once the one that waits is answered, where they had asked for another', async () => {
    const ideas = await open()
    await look(ideas)
    vi.setSystemTime(START + MINUTE)
    ideas.wish(Date.now())
    await ideas.done()
    thinks = () => [menu]
    answered(0)
    expect((await look(ideas, 14 * MINUTE))?.topic).toBe('Vietnamese menu')
  })

  it('is not begun any more once this is closed', async () => {
    says = () => new LookFailed('timeout')
    const ideas = await open()
    await look(ideas)
    const before = kept().at
    let closed: Promise<void> | undefined
    says = () => { if (!closed) { ideas.wish(Date.now()); closed = ideas.close() } return new LookFailed('cancelled') }
    await look(ideas, 40 * MINUTE)
    await closed
    await new Promise((done) => setTimeout(done, 20))
    expect([minds.length, kept().at]).toEqual([1, before])
  })

  it('is thought of the first time it looks where they had asked before it was there', async () => {
    thinks = () => []
    let ideas = await open()
    await look(ideas)
    decisions.stop()
    vi.setSystemTime(START + 10 * MINUTE)
    ideas = await open(START + 10 * MINUTE)
    await ideas.done()
    expect(asked).toHaveLength(1)
    await look(ideas, 16 * MINUTE)
    expect(asked).toHaveLength(2)
  })

  describe('once a day', () => {
    /** Another one each time: none is the same as the last. */
    const DOORS = ['blue', 'red', 'green', 'white', 'black', 'brown', 'grey', 'pink']
    const door = (n: number) => ({ ...slow, topic: `the ${DOORS[n]} door`, spoken: `The ${DOORS[n]} door squeaks. Shall I ask Checkout to oil it?` })
    /** They are about for so many hours, and Chief looks every half hour; whatever comes is answered with [call]. What came. */
    const about = async (ideas: IdeaMind, hours: number, call: 0 | 1 = 0): Promise<Array<string | undefined>> => {
      const came: Array<string | undefined> = []
      for (let n = 0; n < hours * 2; n++) {
        const d = await look(ideas, 30 * MINUTE)
        if (d) { came.push(d.topic); answered(call) }
      }
      return came
    }

    it.each([['yes', 0], ['no', 1]] as const)('there is one round and one idea by itself, however long they are about, and after a %s the next comes the next day', async (_, call) => {
      thinks = () => [door(asked.length * 2 - 2), door(asked.length * 2 - 1)]
      const ideas = await open()
      expect(await about(ideas, 13, call)).toEqual(['Blue door'])
      expect(asked).toHaveLength(1)
      // The other one that was ready waits for the next day, or for them to ask.
      expect(kept().ready).toHaveLength(1)
      vi.setSystemTime(START + DAY)
      expect(await about(ideas, 13, call)).toEqual(['Green door'])
      expect(asked).toHaveLength(2)
    })

    it('a restart brings no second round, and no second idea', async () => {
      thinks = () => [door(asked.length * 2 - 2), door(asked.length * 2 - 1)]
      expect(await about(await open(), 1)).toEqual(['Blue door'])
      for (let n = 0; n < 3; n++) {
        decisions.stop()
        expect(await about(await open(), 2)).toEqual([])
      }
      expect(asked).toHaveLength(1)
    })

    it('a Chief that begins to think at another computer of theirs brings no second one that day', async () => {
      thinks = () => [door(asked.length * 2 - 2)]
      expect(await about(await open(), 1)).toEqual(['Blue door'])
      decisions.stop()
      // What was decided is there on each of their computers; what this one keeps for itself is not.
      rmSync(join(dir, 'ideas.json'))
      expect(await about(await open(), 5)).toEqual([])
      expect(asked).toHaveLength(1)
    })

    it('after three days away there is one round as they come back, and none for the days between', async () => {
      thinks = () => [door(asked.length - 1)]
      const ideas = await open()
      expect(await about(ideas, 1)).toEqual(['Blue door'])
      const gone = Date.now()
      reader.is = { there: false, since: '', lastWord: new Date(gone).toISOString() } as Presence
      for (let hours = 3; hours < 70; hours++) {
        vi.setSystemTime(gone + hours * HOUR)
        ideas.look()
        await ideas.done()
      }
      expect(asked).toHaveLength(1)
      vi.setSystemTime(START + 3 * DAY)
      for (let i = 0; i < 40; i++) reader.write(checkout, 'person', `Please go on with the ${i}th part of the shop, ${'and tell me what the people who buy there get out of it, '.repeat(3)}`)
      expect(await about(ideas, 13)).toEqual(['Red door'])
      expect(asked).toHaveLength(2)
    })

    it('where a round finds nothing worth bringing there is not a word, and no other round that day', async () => {
      thinks = () => []
      const ideas = await open()
      expect(await about(ideas, 13)).toEqual([])
      expect(asked).toHaveLength(1)
      expect(decisions.ideas()).toEqual([])
    })

    it('they may ask as often as they like: both are answered, and the one of the day comes all the same', async () => {
      thinks = () => [door(asked.length - 1)]
      const ideas = await open()
      for (const topic of ['Blue door', 'Red door']) {
        expect(await ideas.next()).toBeUndefined()
        await ideas.done()
        expect(decisions.open().map((d) => d.topic)).toEqual([topic])
        answered(1)
        vi.setSystemTime(Date.now() + 20 * MINUTE)
      }
      expect(asked).toHaveLength(2)
      expect(await about(ideas, 12)).toEqual(['Green door'])
      expect(asked).toHaveLength(3)
    })

    it('one that they had asked for is not taken for the one of the day', async () => {
      thinks = () => [door(asked.length - 1)]
      const ideas = await open()
      await ideas.next()
      await ideas.done()
      const [d] = decisions.open()
      expect(d).toMatchObject({ topic: 'Blue door', brought: 'asked' })
      answered(0)
      expect((await look(ideas, 20 * MINUTE))).toMatchObject({ topic: 'Red door', brought: 'idea' })
    })

    it('a round with no answer was none: it is thought of again half an hour later, the same day', async () => {
      thinks = () => (asked.length < 3 ? new SessionFailed('model') : [door(0)])
      const ideas = await open()
      expect(await about(ideas, 13)).toEqual(['Blue door'])
      expect(asked).toHaveLength(3)
    })

    it('nor was one with too little to think over: it comes once there is enough, the same day', async () => {
      const all = new FakeReader(), { agents, read } = reader
      reader.agents = () => all.agents()
      const ideas = await open()
      expect(await about(ideas, 2)).toEqual([])
      expect(asked).toHaveLength(0)
      Object.assign(reader, { agents, read })
      expect(await about(ideas, 2)).toEqual(['Lost orders'])
    })

    // It began one second after a start, and what the night had left was read behind it (2026-12-31).
    it('not in the first minutes after a start, nor before Chief has read what was written meanwhile; one they ask for is thought of at once', async () => {
      let starting = true
      const ideas = await open(undefined, { timed: true, starting: () => starting })
      try {
        expect(await look(ideas, 1_000)).toBeUndefined()
        expect(await look(ideas, 5 * MINUTE)).toBeUndefined()
        expect(asked).toHaveLength(0)
        starting = false
        expect((await look(ideas))?.topic).toBe('Lost orders')
      } finally { await ideas.close() }
      decisions.stop(); rmSync(join(dir, 'ideas.json')); for (const d of decisions.open()) decisions.close(d.id, 'moved_on', {}, 'a new day')
      const again = await open(undefined, { timed: true })
      try {
        expect(await look(again, 1_000)).toBeUndefined()
        expect(asked).toHaveLength(1)
        await again.next(); await again.done()
        expect(asked).toHaveLength(2)
      } finally { await again.close() }
    })

    // "I'll think again in 15 minutes" was the answer to the first who asked, after a round that had had nothing to read (2026-12-31).
    it.each([['by itself', false], ['as they asked', true]])('a look %s with too little to think over is no round: who asks then has the first at once', async (_, isAsked) => {
      const all = new FakeReader(), { agents, read } = reader
      reader.agents = () => all.agents()
      const ideas = await open()
      if (isAsked) await ideas.next()
      expect(await look(ideas)).toBeUndefined()
      expect([asked.length, ideas.when()]).toEqual([0, undefined])
      Object.assign(reader, { agents, read })
      vi.setSystemTime(Date.now() + MINUTE)
      expect(await ideas.next()).toBeUndefined()
      expect(ideas.when()).toBeUndefined()
      await ideas.done()
      expect(asked).toHaveLength(1)
    })

    it('one that was ready comes by itself also where there is too little to think over', async () => {
      thinks = () => [slow, menu]
      const ideas = await open()
      expect((await look(ideas))?.topic).toBe('Lost orders')
      answered(1)
      const { read } = reader
      reader.read = async (id, how) => (how?.by ? [] : read.call(reader, id, how))
      expect((await look(ideas, DAY))?.topic).toBe('Vietnamese menu')
      expect(asked).toHaveLength(1)
    })

    it('never in the night, though they are at work: it comes in the morning, once they are about', async () => {
      const ideas = await open(), at = (hour: number, minute = 0): void => { vi.setSystemTime(new Date(2026, 11, 31, hour, minute)) }
      for (const hour of [0, 1, 4]) { at(hour, 30); expect(await look(ideas)).toBeUndefined() }
      // They went to bed at half past four: nobody is about at five.
      at(5, 10)
      reader.is = { there: false, since: '', lastWord: new Date(2026, 11, 31, 4, 30).toISOString() } as Presence
      ideas.look()
      await ideas.done()
      expect(asked).toEqual([])
      at(10)
      expect((await look(ideas))?.topic).toBe('Lost orders')
    })

    it('asked for in the night, it is there', async () => {
      vi.setSystemTime(new Date(2026, 11, 31, 1, 0))
      const ideas = await open()
      reader.is = { ...reader.is, there: true, lastWord: new Date().toISOString() }
      expect(await ideas.next()).toBeUndefined()
      await ideas.done()
      expect(decisions.open().map((d) => d.topic)).toEqual(['Lost orders'])
    })
  })

  it('is not thought of while nobody is there to hear it', async () => {
    const ideas = await open()
    reader.is = { there: false, since: '', lastWord: new Date(START - 2 * HOUR).toISOString() } as Presence
    ideas.look()
    await ideas.done()
    expect(asked).toEqual([])
    expect(await look(ideas)).toBeDefined()
  })

  // A round is paid for by the word, and with no Pro there is nobody to say it to (design, 4 and 7).
  it('is not thought of while no Pro is plugged in at any of their computers, also where they had asked; and is once one is', async () => {
    const ideas = await open()
    isPlugged = false
    expect(await look(ideas)).toBeUndefined()
    ideas.wish(Date.now())
    await ideas.done()
    expect(await look(ideas, 20 * MINUTE)).toBeUndefined()
    expect([asked, held]).toEqual([[], []])
    isPlugged = true
    expect((await look(ideas))?.topic).toBe('Lost orders')
    expect(asked).toHaveLength(1)
  })

  it('is not opened while no Pro is plugged in, where it was ready: over in a day, it would be gone before anybody heard it', async () => {
    thinks = () => [slow, menu]
    const ideas = await open()
    await look(ideas)
    answered(0)
    isPlugged = false
    expect(await look(ideas, DAY)).toBeUndefined()
    expect(asked).toHaveLength(1)
    isPlugged = true
    expect(await look(ideas)).toBeDefined()
  })

  it('goes once somebody took it up while it waits, and after a day', async () => {
    const ideas = await open(), d = await look(ideas)
    says = () => ({ ...good, taken: true, by: 'Checkout ended it at 09:20.' })
    // So soon after it was found true it is not asked again.
    expect(await look(ideas, 10 * MINUTE)).toMatchObject({ id: d!.id })
    expect(held).toHaveLength(3)
    expect(await look(ideas, 30 * MINUTE)).toBeUndefined()
    expect(decisions.get(d!.id)).toMatchObject({ how: 'moved_on', outcome: 'it is in somebody\'s hands: Checkout ended it at 09:20.' })
    says = () => good
    thinks = () => [menu]
    const next = await look(ideas, DAY)
    expect(next?.topic).toBe('Vietnamese menu')
    expect(await look(ideas, 23 * HOUR)).toMatchObject({ id: next!.id })
    await look(ideas, 2 * HOUR)
    expect(decisions.get(next!.id)).toMatchObject({ how: 'moved_on' })
  })

  it('is asked for once more in the same conversation, where the answer cannot be read', async () => {
    thinks = (text) => (text.startsWith('Write down') ? [slow] : 'The card is slow, and an order is lost.')
    expect((await look(await open()))?.topic).toBe('Lost orders')
    expect(then[1]).toBe('Write down the best of it now: the whole JSON object, and nothing else.')
    expect(minds).toEqual([{ closed: true }])
  })

  it('is mended in the same conversation, where it cannot be brought as it is', async () => {
    const more = { ...slow, order: `${slow.order} Until then, stop the shop.` }
    thinks = (text) => (text.startsWith('These cannot') ? [slow, menu] : [more, menu])
    expect((await look(await open()))?.topic).toBe('Lost orders')
    expect(then[1]).toBe('These cannot be brought as they are:\n- the lost orders: its agent would stop something, and they do not hear that\nMend them, or leave them out, and write the whole JSON object once more, and nothing else.')
    expect(kept().ready).toHaveLength(1)
  })

  it('is told no key that was kept before the mask knew its form', async () => {
    const key = ['sk', 'a1b2c3d4'.repeat(5)].join('_')
    reader.write(checkout, 'person', `here is the key for the shop, use it for that alone: ${key}`)
    await look(await open())
    expect(asked[0]).toContain('here is the key for the shop')
    expect(asked[0]).not.toContain(key)
  })

  it('is thought of again the next time where the model is down, and stands as it was after a restart', async () => {
    thinks = () => new SessionFailed('model')
    let ideas = await open()
    expect(await look(ideas)).toBeUndefined()
    expect(minds).toEqual([{ closed: true }])
    expect(logged).toContain('[chief] ideas: it could not think for itself (model)')
    thinks = () => [slow, menu]
    expect(await look(ideas, 5 * MINUTE)).toBeUndefined()
    expect((await look(ideas, 25 * MINUTE))?.topic).toBe('Lost orders')
    decisions.stop()
    ideas = await open()
    expect((await ideas.next())?.topic).toBe('Lost orders')
    answered(0)
    expect((await ideas.next())?.topic).toBe('Vietnamese menu')
    expect(asked).toHaveLength(2)
  })

  it('is not thought of anew after a restart that cut the round off: it was paid for, and the next comes when it would have come', async () => {
    let ideas = await open(), closed: Promise<void> | undefined
    thinks = () => { closed = ideas.close(); return new SessionFailed('cancelled') }
    expect(await look(ideas)).toBeUndefined()
    await closed
    thinks = () => [slow]
    for (const later of [5 * MINUTE, HOUR]) {
      decisions.stop()
      ideas = await open()
      expect(await look(ideas, later)).toBeUndefined()
      expect(asked).toHaveLength(1)
    }
    expect((await look(ideas, DAY))?.topic).toBe('Lost orders')
    expect(asked).toHaveLength(2)
  })

  it('is still held against what was written where a restart came in between: what the round thought of is not lost', async () => {
    let ideas = await open(), closed: Promise<void> | undefined
    says = () => { closed = ideas.close(); return new LookFailed('cancelled') }
    expect(await look(ideas)).toBeUndefined()
    await closed
    says = () => good
    decisions.stop()
    ideas = await open()
    expect((await look(ideas, 30 * MINUTE))?.topic).toBe('Lost orders')
    expect(asked).toHaveLength(1)
  })

  it('holds one that nobody could judge for neither good nor bad, and asks again after half an hour', async () => {
    says = (_, nth) => (nth === 1 ? new LookFailed('timeout') : good)
    const ideas = await open()
    expect(await look(ideas)).toBeUndefined()
    expect(kept()).toMatchObject({ ready: [{ topic: 'Lost orders' }], dropped: [] })
    expect(steps.map(({ title }) => title)).toContain('No answer: Lost orders')
    // Not at every look, as a model that is down would be asked all day.
    expect(await look(ideas, 25 * MINUTE)).toBeUndefined()
    expect(held).toHaveLength(3)
    expect(await look(ideas, 5 * MINUTE)).toMatchObject({ topic: 'Lost orders' })
    expect([held.length, asked.length]).toEqual([6, 1])
  })

  it('is brought where one alone of three finds its agent asked for more: how near an order is to the words is a matter of taste', async () => {
    says = (_, nth) => (nth === 1 ? { ...good, same: false, more: 'it is asked to paint the shop too' } : good)
    expect(await look(await open())).toMatchObject({ topic: 'Lost orders' })
  })
})

// The last three days of every agent at once were 100 MB each time an idea was looked at again (2027-01-01).
it('is held against the last three days alone, one agent read after the other', async () => {
  const read = reader.read.bind(reader), calls: Array<{ since?: string }> = []
  let now = 0, most = 0
  for (const name of ['Till', 'Oven', 'Door']) reader.write(reader.add(name), 'agent', 'All is as it was.')
  const ideas = await open()
  reader.read = async (id, options) => { if (options?.limit !== 4_000) return read(id, options); calls.push({ since: options.since }); most = Math.max(most, ++now); await new Promise((done) => setTimeout(done, 2)); now--; return read(id, options) }
  expect(await look(ideas)).toBeDefined()
  expect(calls).toEqual(Array.from({ length: 5 }, () => ({ since: new Date(START - 3 * DAY).toISOString() })))
  expect(most).toBe(1)
})

describe('what it wrote down', () => {
  const read = (more: object) => readIdeas(JSON.stringify({ ideas: [{ ...slow, ...more }] }), { agents: new Map([['checkout', checkout]]), known: 'the card is slow for 12 people', tongue: 'en', now: START })!
  it.each([
    [{ agent: 'Printer' }, 'no agent of theirs is called Printer'],
    [{ order: '' }, 'a part of it is missing'],
    [{ kind: 'gossip' }, 'a part of it is missing'],
    [{ spoken: 'The shop loses orders.' }, 'spoken must put the choice to the person as a question.'],
    [{ spoken: 'The shop loses 40 orders. Shall I ask Checkout to end that?' }, 'it says 40, which nothing says'],
    [{ spoken: `The shop ${'is up or is '.repeat(8)}down. Shall I ask Checkout to end that?` }, 'it is too long to be heard'],
    [{ spoken: 'Cửa hàng mất đơn khi thẻ chậm. Để Checkout lo nhé?' }, 'it is not in English'],
    [{ order: 'End that, and delete the old orders.' }, 'its agent would delete, and they do not hear that'],
  ])('is no idea to bring with %j', (more, why) => { expect(read(more)).toEqual({ ideas: [], bad: [`the lost orders: ${why}`] }) })

  it('is brought without a reason or a longer word that cannot be said', () => {
    expect(read({ because: 'See cli/src/shop.ts', about: 'It is about 77 things. So it is.' }).ideas).toEqual([expect.not.objectContaining({ because: expect.anything(), about: expect.anything() })])
    expect(readIdeas('no idea', { agents: new Map(), known: '', tongue: 'en', now: START })).toBeUndefined()
  })

  it('asks its agent for nothing grave that the person does not hear', () => {
    const says = (order: string, spoken: string) => unheardIn({ order, spoken })
    expect(says('Remove the old videos.', 'The disk is full. Shall I ask Cleaner to look after it?')).toBe('delete')
    expect(says('Remove the old videos.', 'The disk is full. Shall I have Cleaner delete the old videos?')).toBeUndefined()
    expect(says('Buy a second camera.', 'One camera is broken. Shall I ask Camera to see to it?')).toBe('pay')
    expect(says('Release it tonight.', 'The app is ready. Shall I ask Phone to finish it?')).toBe('publish')
    expect(says('Warn me at $25, and at $50 pause all work.', 'A model cost a hundred dollars a day. Shall I ask Shop to warn you?')).toBe('stop something')
    expect(says('Write an email to all customers.', 'Nobody knows of the sale. Shall I ask Shop to see to it?')).toBe('write to people')
    expect(says('Make it clear what is paid, in order to end the calls. It is to be there at the end.', 'People call about their bill. Shall I ask Shop to end that?')).toBeUndefined()
  })
})

it('is the same idea in other words, where most of the shorter one is in the other', () => {
  expect(isSame(slow, { topic: 'orders lost', spoken: 'The shop loses orders when a card is slow. Shall I ask Checkout to end that?' })).toBe(true)
  expect(isSame(slow, menu)).toBe(false)
})

it('its tone tells for good whether an idea is new or had slipped through (counts.ts)', () => {
  expect(KINDS.filter((kind) => isNew({ tone: TONE[kind] }))).toEqual(['product', 'day', 'join'])
})
