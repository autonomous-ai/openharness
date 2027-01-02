/** No clip stays open for long in silence while orders go: what is through is said, and the rest in a clip of its own (2026-12-31). Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefClip } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

/** A Pro that plays what it gets: a second for fifteen letters, one clip at a time, and it says as each is over. */
class PlayingPro extends FakeDevices {
  tells: (id: number) => void = () => {}
  /** The longest that a clip lay open with nothing to play. */
  stillest = 0
  /** They speak, and it takes nothing. */
  isSpokenTo = false
  private open?: { id: number; until: number; isWhole: boolean }
  /** They tapped: what it plays is over. */
  stops(): void { this.open = undefined }
  override async say(clip: ChiefClip): Promise<boolean> {
    if (this.isSpokenTo) return false
    const now = Date.now(), on = this.open?.id === clip.id ? this.open : undefined
    if ((this.open && !on) || on?.isWhole) return false
    if (!await super.say(clip)) return false
    if (on) this.stillest = Math.max(this.stillest, now - on.until)
    const until = Math.max(now, on?.until ?? 0) + clip.text.length / 15 * 1_000, its = { id: clip.id, until, isWhole: !clip.more }
    this.open = its
    if (its.isWhole) setTimeout(() => { this.open = undefined; this.tells(clip.id) }, until - now)
    return true
  }
}

const SITE = 'Tell Site to draft a lunch invitation for noon.', GARDEN = 'Tell Garden to water the roses.', BOTH = `${SITE} ${GARDEN}`, HANG = 'Tell Garden to hang it up.'
const ASK = 'Tell Site to ask Garden for the numbers.', FISH = 'Tell Garden to feed the fish.', TULIPS = 'tell them to plant tulips instead'
const ORDERS = [{ agents: ['Site'], message: 'Draft a lunch invitation for noon.', words: SITE }, { agents: ['Garden'], message: 'Water the roses.', words: GARDEN }, { agents: ['Garden'], message: 'Hang the invitation up.', words: HANG },
  { agents: ['Site'], message: 'Ask Garden for the numbers.', words: ASK }, { agents: ['Garden'], message: 'Feed the fish.', words: FISH }, { agents: ['Garden'], message: 'Plant tulips.', words: TULIPS }] as const
let devices: PlayingPro, decisions: Decisions, talk: Talk, its: FakeReader, dir: string, steps: number, judgeMs: number, sendMs: Record<string, number>, fails: Set<string>, answers: string, isInTurn: boolean, tellAt: number, fit: 'so' | undefined, quotes: string | undefined, siteMs: number, fishMs: number, isStubborn: boolean, isRooms: string | undefined, whomMs: number
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms) })
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  devices = new PlayingPro(); its = new FakeReader(); dir = folder(); steps = judgeMs = 0; sendMs = {}; fails = new Set(); answers = ''; isInTurn = false; tellAt = 0; fit = 'so'; quotes = undefined; siteMs = fishMs = 0; isStubborn = false; isRooms = undefined; whomMs = 0
  const agents = new Map(['Site', 'Garden'].map((name) => [its.add(name).id, name]))
  devices.taking = async ({ agentId }) => { const name = agents.get(agentId)!; await wait(sendMs[name] ?? 0); return fails.has(name) ? { ok: false, reason: 'It has stopped.' } : { ok: true } }
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book, reader: its, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader: its, decisions, devices, fits: async ({ to, message }) => { await wait(message.includes('fish') ? fishMs : to === 'Garden' ? judgeMs : siteMs); return fit } })
  talk = openTalk({
    book, reader: its, decisions, notes, delivery, devices, log: () => {},
    session: { ask: async (_, { onCalls, signal } = {}) => {
      const turn = talk.turn()!, all = ORDERS.filter(({ words }, i) => turn.heard.includes(words) || (isStubborn && i < 2)).map((one) => (quotes && turn.heard.includes(quotes) ? { ...one, words: quotes } : one))
      await wait(tellAt)
      const calls: Calls = { all: all.map((input) => ({ name: 'tell', input })), whole: Promise.resolve(), begun: 0 }
      if (all.length) onCalls?.(calls)
      const run = async (input: { agents: readonly string[]; message: string; words: string }): Promise<void> => {
        if (signal?.aborted) return
        calls.begun++
        await delivery.tell(turn, { ...input, agents: [...input.agents] })
        calls.over = (calls.over ?? 0) + 1; calls.onOver?.()
      }
      if (isInTurn) for (const one of all) await run(one)
      else await Promise.all(all.map(run))
      return { text: `<say>${all.length ? '' : answers}</say>`, tokens: 1 }
    }, close: async () => {} },
    whom: async (asked) => { await wait(whomMs); return isRooms !== undefined && JSON.stringify(asked).includes(isRooms) ? -4 : 4 }, through: async ({ said }) => ({ through: said.endsWith(' the') ? 0.04 : 0.96, telling: 0 }), trace: (step) => step.id ?? `t${++steps}`,
  })
  devices.tells = (id) => talk.line({ said: { id, ok: true } })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const hear = (text: string): void => talk.line({ heard: { id: randomUUID(), text, ms: 2_000 } })
/** They speak for four seconds, and [text] is what they said. */
const speak = async (text: string): Promise<void> => {
  devices.isSpokenTo = true; talk.line({ speaking: true }); await pass(4_000)
  devices.isSpokenTo = false; talk.line({ speaking: false }); hear(text)
}
const said = (): string[] => devices.clips.map((one) => one.text)
const went = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
const GOING = /^(?:I'm passing that on|They'll have it in a second|I'll get that to them)\./

describe('two orders close together', () => {
  // As Claude Code runs them, one after another, and all at once.
  it.each([false, true])('the second is judged for long: the first is told of meanwhile, and the second in a clip of its own (one after another: %s)', async (inTurn) => {
    isInTurn = inTurn; judgeMs = 20_000
    hear(BOTH); await pass(12_000)
    expect(said()).toEqual([expect.stringMatching(/Site/)])
    expect(said()[0]).not.toMatch(/Garden/)
    await pass(15_000)
    expect(said()).toHaveLength(2)
    expect(said()[1]).toMatch(/Garden/)
    expect(said()[1]).not.toMatch(/Site/)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(devices.stillest).toBeLessThan(7_000)
  })
  it('both are quick: one clip, as before', async () => {
    judgeMs = 2_000
    hear(BOTH); await pass(12_000)
    expect(said()).toHaveLength(1)
    expect(said()[0]).toMatch(/Site.*Garden/)
  })
  it.each(['Thanks.', 'Okay.', 'How is Site doing?'])('they speak as the second is judged still, and it is not lost: "%s"', async (words) => {
    judgeMs = 12_000; answers = '[calm] It is nearly there.'
    hear(BOTH); await pass(11_000)
    expect(said()).toHaveLength(1)
    hear(words); await pass(40_000)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(said().slice(1).join(' ')).toMatch(/Garden/)
  })
  it('one that has not begun is not lost either', async () => {
    isInTurn = true; sendMs = { Site: 14_000 }
    hear(BOTH); await pass(10_000)
    expect(said()).toEqual([expect.stringMatching(GOING)])
    hear('Thanks.'); await pass(40_000)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(said().slice(1).join(' ')).toMatch(/Garden/)
  })
  it.each(['No, stop.', 'Never mind that.'])('they take it back as it is judged still: it goes to nobody ("%s")', async (words) => {
    judgeMs = 12_000
    hear(BOTH); await pass(11_000)
    hear(words); await pass(40_000)
    expect(went()).not.toContain(ORDERS[1].message)
  })
  it('they say nothing for the whole time that the microphone is open: it goes all the same, and they hear so', async () => {
    judgeMs = 20_000
    hear(BOTH); await pass(12_000)
    talk.line({ over: 'silence' }); await pass(40_000)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(said().slice(1).join(' ')).toMatch(/Garden/)
  })
})

describe('what has not gone goes by itself only where nothing else is lost or goes twice with it', () => {
  const LEFT = /The rest isn't done yet\./
  it.each([
    ['a limit stands behind it', `${BOTH} But not before six.`, undefined],
    ['it leans on the one that went', `${SITE} ${HANG}`, undefined],
    ['the model quotes both for each', BOTH, BOTH],
  ])('%s: it goes to nobody, and they hear so', async (_, words, quote) => {
    judgeMs = 14_000; quotes = quote
    hear(words); await pass(12_000)
    hear('Thanks.'); await pass(40_000)
    expect(went()).toEqual([ORDERS[0].message])
    expect(said().slice(1).join(' ')).toMatch(LEFT)
  })
  it('nothing of it went: all that they said goes with their next words, and is written down', async () => {
    judgeMs = 20_000
    hear(`The sun is out today. ${GARDEN}`); await pass(14_000)
    hear('Thanks.'); await pass(40_000)
    const kept: string[] = []
    new Book(dir).news('talk', (line) => { kept.push((line as unknown as { heard: string }).heard) })
    expect(went()).toEqual([ORDERS[1].message])
    expect(kept.join(' ')).toContain('The sun is out today.')
  })
  it('"Uh-uh." is a no', async () => {
    judgeMs = 20_000
    hear(GARDEN); await pass(14_000)
    hear('Uh-uh.'); await pass(40_000)
    expect(went()).toEqual([])
  })
  it('they begin to put it right, and stop in the middle: it does not go as it was', async () => {
    judgeMs = 14_000
    hear(BOTH); await pass(11_000)
    const id = randomUUID(), text = 'Actually, make it the'
    talk.line({ perhaps: { id, text, silentMs: 1_500 } }); await pass(800)
    talk.line({ heard: { id, text, ms: 1_000 } }); await pass(8_000)
    hear('tulips.'); await pass(40_000)
    expect(went()).toEqual([ORDERS[0].message])
    expect(said().slice(1).join(' ')).toMatch(LEFT)
  })
  it.each(['tap', 'wait'])('they tap, or say "Wait.", and speak of something else: they hear that it did not go (%s)', async (how) => {
    judgeMs = 20_000; answers = '[calm] It is nearly there.'
    hear(BOTH); await pass(12_000)
    if (how === 'tap') { talk.line({ over: 'silence' }); await pass(1_000); talk.line({ touch: 'talk' }) } else hear('Wait.')
    await pass(1_000); hear('How is Site doing?'); await pass(40_000)
    expect(went()).toEqual([ORDERS[0].message])
    expect(said().at(-1)).toMatch(LEFT)
  })
})

it('the first did not get there, and they speak as the second is judged still: the second goes, and they are asked about the first', async () => {
  fails.add('Site'); judgeMs = 14_000
  hear(BOTH); await pass(12_000)
  hear('Thanks.'); await pass(40_000)
  talk.line({ over: 'silence' }); await pass(5 * 60_000)
  expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
  expect(said().filter((one) => /Site.*Send it again\?/.test(one))).toHaveLength(1)
})

describe('they speak just as it is known what came of the rest', () => {
  beforeEach(() => { judgeMs = 12_000; answers = '[calm] It is nearly there.' })
  it('it went: their next answer begins with that', async () => {
    hear(BOTH); await pass(10_500); await speak('How is Site doing?'); await pass(20_000)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(said().at(-1)).toMatch(/Garden.*nearly there/)
  })
  it('it did not get there: they are asked', async () => {
    fails.add('Garden')
    hear(BOTH); await pass(10_500); await speak('How is Site doing?'); await pass(20_000)
    talk.line({ over: 'silence' }); await pass(5 * 60_000)
    expect(said().at(-1)).toMatch(/Garden.*Send it again\?/)
  })
  it('it is asked back: they hear that it has not gone, and a yes is not to what they never heard', async () => {
    fit = undefined
    hear(GARDEN); await pass(10_500); await speak('How is Site doing?'); await pass(20_000)
    expect(said().at(-1)).toMatch(/That isn't done yet\. .*nearly there/)
    hear('Yes.'); await pass(20_000)
    expect(went()).toEqual([])
  })
  it('nobody speaks: it is asked in a clip of its own, and their yes sends it', async () => {
    fit = undefined
    hear(GARDEN); await pass(20_000)
    expect(said().at(-1)).toMatch(/Garden.*\?$/)
    hear('Yes.'); await pass(20_000)
    expect(went()).toEqual([ORDERS[1].message])
  })
})

describe('one order, and an agent that is slow to take it', () => {
  it('one line as it goes, and what came of it in a clip of its own', async () => {
    sendMs = { Site: 18_000 }
    hear(SITE); await pass(12_000)
    expect(said()).toEqual([expect.stringMatching(GOING)])
    await pass(15_000)
    expect(said()).toHaveLength(2)
    expect(said()[1]).toMatch(/Site/)
    expect(said()[1]).not.toMatch(GOING)
    expect(went()).toHaveLength(1)
  })
  it('it is called late: the clip is open for no longer', async () => {
    tellAt = 13_000; judgeMs = 20_000
    hear(GARDEN); await pass(60_000)
    expect(went()).toEqual([ORDERS[1].message])
    expect(devices.clips).toHaveLength(2)
  })
  it.each([['How is Garden doing?', 1], ['No, stop.', 0]])('it takes longer than an answer may, they say "%s", and it does not get there: they are asked (%d), once', async (words, times) => {
    sendMs = { Site: 40_000 }; fails.add('Site'); answers = '[calm] It is nearly there.'
    hear(SITE); await pass(30_000)
    hear(words); await pass(2 * 60_000)
    talk.line({ over: 'silence' }); await pass(5 * 60_000)
    expect(said().filter((one) => /Site.*Send it again\?/.test(one))).toHaveLength(times)
  })
  it.each([['Thanks.', 'words'], ['', 'silence']])('it did not get there, and they had gone on (%s%s): they hear of it', async (words) => {
    sendMs = { Site: 18_000 }; fails.add('Site')
    hear(SITE); await pass(12_000)
    if (words) hear(words); else talk.line({ over: 'silence' })
    await pass(3 * 60_000)
    expect(said().slice(1).join(' ')).toMatch(/Site/)
  })
})

/** What waits is called off by code: whatever the model makes of it, nobody gets it. */
describe('they call off an order that has not gone', () => {
  const NOT = /^\[?.*?(?:Not sent to Garden\.|Chưa gửi cho Garden\.)/
  const GARDENS = ['Cancel the Garden one.', 'Actually, not Garden.', 'Khoan, đừng gửi cho Garden.', 'Thôi, bỏ cái cho Garden.']
  it.each([...GARDENS, 'Forget it.', 'Thôi, bỏ đi.'].flatMap((one) => [[one, false], [one, true]] as const))('"%s", and the other one went (a model that sends both again: %s)', async (words, stubborn) => {
    judgeMs = 14_000
    hear(BOTH); await pass(12_000)
    expect(said()).toEqual([expect.stringMatching(/Site/)])
    isStubborn = stubborn
    hear(words); await pass(2_000)
    expect(said().at(-1)).toMatch(NOT)
    await pass(60_000)
    expect(went()).toEqual([ORDERS[0].message])
    expect(said()).toHaveLength(2)
  })
  it.each([...GARDENS, 'Cancel the second one.'].flatMap((one) => [[one, false], [one, true]] as const))('"%s", and the other one goes on (a model that sends both again: %s)', async (words, stubborn) => {
    judgeMs = siteMs = 14_000
    hear(BOTH); await pass(11_000)
    isStubborn = stubborn
    hear(words); await pass(60_000)
    expect(went()).toEqual([ORDERS[0].message])
    expect(said().slice(1).join(' ')).toMatch(NOT)
    expect(said().slice(1).join(' ')).toMatch(/Site/)
  })
  it.each(GARDENS)('"%s", before the model has called any of them', async (words) => {
    tellAt = 9_000
    talk.line({ heard: { id: randomUUID(), text: BOTH, ms: 0 } }); await pass(3_000)
    hear(words); await pass(60_000)
    expect(went()).toEqual([ORDERS[0].message])
    expect(said().join(' ')).toMatch(/Garden\./)
  })
  // The microphone is shut as long as the light says that it goes: they tap, and speak.
  it.each(GARDENS)('they tap first: "%s"', async (words) => {
    tellAt = 9_000
    hear(BOTH); await pass(6_000)
    devices.stops(); talk.line({ touch: 'talk' }); await pass(1_500)
    hear(words); await pass(60_000)
    expect(went()).toEqual([ORDERS[0].message])
    expect(said().join(' ')).toMatch(NOT)
    expect(said().join(' ')).not.toMatch(/isn't done|chưa làm/)
  })
  it.each(['Forget it.', 'Never mind.', 'Thôi, bỏ đi.', 'Stop.'])('"%s" of one order alone: that is all there is', async (words) => {
    judgeMs = 20_000
    hear(GARDEN); await pass(12_000)
    hear(words); await pass(60_000)
    expect(went()).toEqual([])
    expect(said().at(-1)).toMatch(NOT)
    expect(said()).toHaveLength(2)
  })
  it('both, in one word', async () => {
    judgeMs = siteMs = 14_000
    hear(BOTH); await pass(11_000)
    hear('Cancel both.'); await pass(60_000)
    expect(went()).toEqual([])
    expect(said().at(-1)).toMatch(/Not sent to Site and Garden\./)
  })
  it.each([
    ['Site.', [0]], ['Just the Garden one.', [1]], ['Both.', [0, 1]], ['Neither.', []], ['No.', []], ['Not Garden.', [0]],
  ] as const)('"Forget it." with two that wait: neither goes, and they are asked which. "%s"', async (words, goes) => {
    judgeMs = siteMs = 14_000
    hear(BOTH); await pass(11_000)
    hear('Forget it.'); await pass(20_000)
    expect(went()).toEqual([])
    expect(said()).toHaveLength(2)
    expect(said().at(-1)).toMatch(/Site and Garden have not got it yet\. Which one should still go\?$/)
    judgeMs = siteMs = 0
    hear(words); await pass(60_000)
    expect(went()).toEqual(goes.map((i) => ORDERS[i]!.message))
  })
  it('they want something else in the same breath: that is answered, and the order goes to nobody', async () => {
    judgeMs = 14_000; answers = '[calm] It is nearly there.'
    hear(BOTH); await pass(12_000)
    hear('Cancel the Garden one. How is Site doing?'); await pass(60_000)
    expect(went()).toEqual([ORDERS[0].message])
    expect(said().at(-1)).toMatch(/Not sent to Garden\. .*nearly there/)
  })
  it.each([['Forget it. How is Site doing?', '[calm] It is nearly there.'], ['Never mind. What time is it in Oslo?', '[calm] Ten past four.'], ['Thôi, bỏ đi. Site sao rồi?', '[calm] Site gần xong rồi.']])('with two that wait, what they ask beside it is answered, and they are asked which: "%s"', async (words, answer) => {
    judgeMs = siteMs = 14_000; answers = answer
    hear(BOTH); await pass(11_000)
    hear(words); await pass(60_000)
    expect(went()).toEqual([])
    const all = said().slice(1).join(' ')
    expect(all).toContain(answer.replace('[calm] ', ''))
    expect(all).toMatch(/(?:Which one should still go|Vẫn gửi cho bên nào)\?$/)
    expect(all.match(/Which one|bên nào/g)).toHaveLength(1)
    judgeMs = siteMs = 0
    hear('Site.'); await pass(60_000)
    expect(went()).toEqual([ORDERS[0].message])
  })
  it('they go on before they were asked which: they are asked all the same', async () => {
    judgeMs = siteMs = 14_000; answers = '[calm] It is nearly there.'
    hear(BOTH); await pass(11_000)
    hear('Forget it. How is Site doing?'); await pass(1)
    hear('What time is it in Oslo?'); await pass(120_000)
    expect(went()).toEqual([])
    expect(said().join(' ')).toMatch(/Site/)
    expect(said().join(' ')).toMatch(/not got it yet|never reached|Still send it/)
  })
  describe('what is still to be asked behind an answer is asked once, however that turn ends', () => {
    const ASKED = /Site and Garden have not got it yet\. (?:Which one should still go|Send it)\?/, FOR_FISH = 'Forget it. Tell Garden to feed the fish.'
    const times = (): number => said().filter((one) => ASKED.test(one)).length
    beforeEach(async () => { judgeMs = siteMs = 14_000; answers = '[calm] It is nearly there.'; hear(BOTH); await pass(11_000) })
    /** The talk is over by itself, and Chief may begin one. */
    const later = async (): Promise<void> => { await pass(60_000); talk.line({ over: 'silence' }); await pass(80 * 60_000) }
    const quietIsOver = async (): Promise<void> => { talk.line({ pro: true, quiet: true }); talk.line({ over: 'end' }); await pass(61 * 60_000); talk.line({ pro: true, quiet: false }); await pass(20 * 60_000) }
    it.each([500, 3_000, 5_500])('they go on %i ms later, while that is thought about: nothing goes', async (after) => {
      tellAt = 5_000
      hear('Forget it. How is Site doing?'); await pass(after)
      devices.stops(); hear('What time is it in Oslo?'); await later()
      expect(went()).toEqual([])
      expect(times()).toBe(1)
    })
    it.each([['Cancel the Garden one. How is Site doing?', 500, 0], ['Cancel the Garden one. How is Site doing?', 500, 2_000], ['Cancel the Garden one.', 500, 2_000], ['Forget it. How is Site doing?', 500, 2_000], ['Forget it.', 500, 2_000]] as const)('"%s", and they go on %i ms later (whose words those are takes %i ms): what they called off goes to nobody', async (words, after, takes) => {
      tellAt = 5_000; whomMs = takes
      hear(words); await pass(after)
      devices.stops(); hear('What time is it in Oslo?'); await later()
      expect([went(), times()]).toEqual(words.startsWith('Forget') ? [[], 1] : [[ORDERS[0].message], 0])
    })
    it('they want quiet behind it: it is not asked into that', async () => {
      hear('Forget it. How is Site doing? And then be quiet for an hour.'); await pass(20_000)
      expect(said().at(-1)).toMatch(/nearly there.*Quiet for an hour\.$/)
      expect(said().at(-1)).not.toContain('?')
      await quietIsOver()
      expect(times()).toBe(1)
    })
    it.each(['Forget it. Be quiet for an hour.', 'Forget it. Goodbye.'])('"%s"', async (words) => {
      hear(words); await pass(20_000)
      const isAsked = times()
      await quietIsOver()
      expect([times(), went()]).toEqual([1, []])
      if (isAsked) expect(devices.clips.find(({ text }) => ASKED.test(text))).not.toHaveProperty('ends', true)
    })
    it('an order in it goes, and they hear of both', async () => {
      hear(FOR_FISH); await later()
      expect(went()).toEqual(['Feed the fish.'])
      expect(said().join(' ')).toMatch(/Garden.*Which one should still go\?/)
      expect(times()).toBe(1)
    })
    it('that order is asked back: they hear that question, and a yes is to it', async () => {
      fit = undefined
      hear(FOR_FISH); await pass(20_000)
      expect(said().at(-1)).toMatch(/feed the fish\?$/)
      fit = 'so'
      hear('Yes.'); await later()
      expect(went()).toEqual(['Feed the fish.'])
      // Garden has had another order since, and is asked about by itself.
      expect(said().filter((one) => /^(?:\[\w+\] )?Site has not got it yet\. Send it\?/.test(one))).toHaveLength(1)
    })
    it('the model has to ask what they mean: they hear that', async () => {
      answers = '[curious] Which title do you mean?'
      hear('Forget it. Is the title any good?'); await pass(20_000)
      expect(said().at(-1)).toMatch(/Which title do you mean\?$/)
      await later()
      expect(times()).toBe(1)
    })
    it('they speak just as it is known what came of that order: it is asked later', async () => {
      fishMs = 12_000
      hear(FOR_FISH); await pass(10_500); await speak('What time is it in Oslo?'); await later()
      expect(went()).toEqual(['Feed the fish.'])
      expect(times()).toBe(1)
    })
    it('a long answer: they hear all of the question, and what they called off is written down', async () => {
      answers = '[calm] Site has the first half of the menu ready, with the soups and the salads and the bread, and it is still looking for the prices of the fish and of the wine for the weekend.'
      hear('Forget it. How is Site doing?'); await pass(60_000)
      expect(said().at(-1)).toMatch(/Site and Garden have not got it yet\. Which one should still go\?$/)
      expect(said().at(-1)!.length).toBeLessThanOrEqual(210)
      const kept: string[] = []
      new Book(dir).news('talk', (line) => { kept.push((line as unknown as { heard: string }).heard) })
      expect(kept.join(' ').split('water the roses')).toHaveLength(2)
    })
    it('they say it once more before they were asked', async () => {
      tellAt = 5_000
      hear('Forget it. How is Site doing?'); await pass(3_000)
      devices.stops(); hear('Forget it.'); await later()
      expect(went()).toEqual([])
      expect(times()).toBe(1)
    })
  })
  it.each(['Cancel the Garden one.', 'Forget it.'])('somebody else says it to the room: the order goes on ("%s")', async (words) => {
    judgeMs = 14_000; isRooms = words
    hear(BOTH); await pass(12_000)
    talk.line({ heard: { id: randomUUID(), text: words, ms: 2_000, loud: 5 } }); await pass(60_000)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(said().join(' ')).not.toMatch(/Not sent to/)
  })
  it('what they called off is written down with the order', async () => {
    hear(GARDEN); tellAt = 9_000; await pass(1_000)
    hear('Never mind.'); await pass(60_000)
    const kept: string[] = []
    new Book(dir).news('talk', (line) => { kept.push((line as unknown as { heard: string }).heard) })
    expect(kept.join(' ')).toContain('water the roses')
  })
  it('the other one is on its way still: a model that sends it again gives it to nobody twice', async () => {
    sendMs = { Site: 25_000 }; judgeMs = 40_000
    hear(BOTH); await pass(12_000)
    isStubborn = true
    hear('Cancel the Garden one. How is Site doing?'); await pass(90_000)
    // Site is asked how it is, and gets the order once.
    expect(went().filter((one) => one !== 'How is Site doing?')).toEqual([ORDERS[0].message])
  })
  it('what they want in its place goes to that agent', async () => {
    judgeMs = 14_000
    hear(GARDEN); await pass(10_000)
    judgeMs = 0
    hear(`Cancel the Garden one, ${TULIPS}.`); await pass(60_000)
    expect(went()).toEqual(['Plant tulips.'])
  })
  it('what stood behind the order they called off goes to nobody else', async () => {
    judgeMs = siteMs = 14_000
    hear(`${BOTH} Use the blue can.`); await pass(11_000)
    hear('Cancel the Garden one.'); await pass(60_000)
    expect(went()).toEqual([ORDERS[0].message])
    expect(devices.sends[0]!.text).not.toMatch(/blue can/)
  })
  it('an order that only speaks of Garden is one order, and Site\'s', async () => {
    siteMs = 20_000
    hear(ASK); await pass(12_000)
    hear('Forget it.'); await pass(60_000)
    expect(went()).toEqual([])
    expect(said().at(-1)).toMatch(/Not sent to Site\.$/)
  })
  it('a word of the other order was doubted: it goes all the same', async () => {
    judgeMs = siteMs = 14_000
    talk.line({ heard: { id: randomUUID(), text: BOTH, ms: 2_000, unsure: ['lunch'] } }); await pass(11_000)
    hear('Cancel the Garden one.'); await pass(60_000)
    expect(went()).toEqual([expect.stringMatching(/draft a lunch invitation for noon/i)])
  })
  it('every word was doubted: the other order is asked about still', async () => {
    judgeMs = siteMs = 14_000
    talk.line({ heard: { id: randomUUID(), text: BOTH, ms: 2_000, unsure: BOTH.split(' ') } }); await pass(11_000)
    hear('Cancel the Garden one.'); await pass(60_000)
    expect(went()).toEqual([])
    expect(said().at(-1)).toMatch(/Site: draft a lunch invitation for noon\?$/)
  })
  it.each([['Yes.', /Which one should still go\?$/, []], ['The second one.', /Garden/, [1]], ['None of them.', /Nothing sent\.$/, []], ['Cancel both.', /Nothing sent\.$/, []]] as const)('asked which one should still go: "%s"', async (words, hears, goes) => {
    judgeMs = siteMs = 14_000
    hear(BOTH); await pass(11_000)
    hear('Forget it.'); await pass(20_000)
    judgeMs = siteMs = 0
    hear(words); await pass(60_000)
    expect(went()).toEqual(goes.map((i) => ORDERS[i]!.message))
    expect(said().at(-1)).toMatch(hears)
  })
  it('they tapped, and said nothing: an hour later "Forget it." is of something else', async () => {
    judgeMs = 20_000
    hear(GARDEN); await pass(12_000)
    devices.stops(); talk.line({ touch: 'talk' }); await pass(2_000)
    talk.line({ over: 'silence' }); await pass(60 * 60_000)
    hear('Forget it.'); await pass(30_000)
    expect(said().join(' ')).not.toMatch(/Not sent to/)
  })
  it('it is of what went already: what waits goes on', async () => {
    judgeMs = 14_000
    hear(BOTH); await pass(12_000)
    hear('Cancel the Site one.'); await pass(60_000)
    expect(went()).toContain(ORDERS[1].message)
    expect(said().join(' ')).not.toMatch(/Not sent to Garden/)
  })
})

describe('the talk is taken from them before an order went', () => {
  const ASKS = /Garden has not got it yet\. Send it\?$/
  it.each((['lost', 'elsewhere'] as const).flatMap((how) => [[how, 'Yes.', 1], [how, 'No.', 0]] as const))('%s: they are asked as they talk again, and "%s" sends it %d times', async (how, words, times) => {
    judgeMs = 20_000
    hear(BOTH); await pass(12_000)
    talk.line({ over: how }); if (how === 'lost') { talk.line({ pro: false, quiet: false }); await pass(30_000); talk.line({ pro: true, quiet: false }) }
    await pass(5 * 60_000)
    expect(went()).toEqual([ORDERS[0].message])
    expect(said().filter((one) => ASKS.test(one))).toHaveLength(1)
    judgeMs = 0
    hear(words); await pass(60_000)
    expect(went()).toEqual([ORDERS[0].message, ...(times ? [ORDERS[1].message] : [])])
  })
  const lost = async (): Promise<void> => { devices.stops(); talk.line({ over: 'lost' }); await pass(5 * 60_000); judgeMs = siteMs = fishMs = 0; sendMs = {} }
  it('Site has the order that speaks of Garden, or gets it now: nobody is asked about Garden, and it goes once', async () => {
    sendMs = { Site: 20_000 }
    hear(ASK); await pass(12_000); await lost()
    expect(said().join(' ')).not.toMatch(/not got it yet/)
    expect(went()).toEqual(['Ask Garden for the numbers.'])
  })
  it('the second order for one agent is asked about too', async () => {
    fishMs = 20_000
    hear(`${GARDEN} ${FISH}`); await pass(12_000)
    expect(went()).toEqual([ORDERS[1].message])
    await lost()
    expect(said().at(-1)).toMatch(ASKS)
    hear('Yes.'); await pass(60_000)
    expect(went()).toEqual([ORDERS[1].message, 'Feed the fish.'])
  })
  it('a word of it was doubted: it goes with their yes', async () => {
    judgeMs = 20_000
    talk.line({ heard: { id: randomUUID(), text: GARDEN, ms: 2_000, unsure: ['roses'] } }); await pass(12_000); await lost()
    hear('Yes.'); await pass(60_000)
    expect(went()).toEqual(['Water the roses.'])
  })
  it('every word of it was doubted: a yes to "send it" does not make them theirs', async () => {
    judgeMs = 20_000
    talk.line({ heard: { id: randomUUID(), text: GARDEN, ms: 2_000, unsure: GARDEN.split(' ') } }); await pass(12_000); await lost()
    hear('Yes.'); await pass(60_000)
    expect(went()).toEqual([])
    expect(said().at(-1)).toMatch(/Garden: water the roses\?$/)
  })
  it('a doubted word beside the yes changes nothing', async () => {
    judgeMs = 20_000
    hear(GARDEN); await pass(12_000); await lost()
    talk.line({ heard: { id: randomUUID(), text: 'Yes, thanks.', ms: 2_000, unsure: ['thanks'] } }); await pass(60_000)
    expect(went()).toEqual([ORDERS[1].message])
  })
  it('what else they order behind their yes goes too', async () => {
    judgeMs = 20_000
    hear(GARDEN); await pass(12_000); await lost()
    hear(`Yes. ${SITE}`); await pass(60_000)
    expect(went().sort()).toEqual([ORDERS[0].message, ORDERS[1].message])
  })
  it('that agent has another order since: they hear which one never went', async () => {
    judgeMs = 20_000
    hear(GARDEN); await pass(12_000)
    devices.stops(); talk.line({ over: 'lost' }); await pass(100); judgeMs = 0
    talk.line({ touch: 'talk' }); hear(HANG); await pass(60_000)
    talk.line({ over: 'silence' }); await pass(10 * 60_000)
    expect(said().at(-1)).toMatch(/'Water the roses' never reached Garden\. Still send it\?$/)
  })
  it('the record has each order once', async () => {
    judgeMs = 20_000
    hear(BOTH); await pass(12_000); await lost()
    hear('Yes.'); await pass(60_000)
    const kept: string[] = []
    new Book(dir).news('talk', (line) => { kept.push((line as unknown as { heard: string }).heard) })
    expect(kept.join(' ').split('water the roses')).toHaveLength(2)
    expect(kept).toContain('Yes.')
  })
  it('its agent was named with a limit behind both: that goes with it', async () => {
    judgeMs = 20_000
    hear(`${BOTH} But not before six.`); await pass(12_000)
    talk.line({ over: 'lost' }); await pass(5 * 60_000)
    expect(said().at(-1)).toMatch(ASKS)
    judgeMs = 0
    hear('Yes.'); await pass(60_000)
    expect(went()).toEqual([ORDERS[0].message, ORDERS[1].message])
    expect(devices.sends.at(-1)!.text).toMatch(/not before six/)
  })
})
