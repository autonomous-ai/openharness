import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUSY_MS, busyUntil, isBusy, isWait, openingSaid, openOpening, wantsIt, type Around, type Begun, type Opening } from './opening.js'
import type { Waits } from './picking.js'

const topics: Record<string, string> = { a: 'Camera prices', b: 'Lamp arm', c: 'Mac 2' }
let open: string[], around: Around, begun: { asked: Set<string>; at: number; busyUntil: number; times: number }
let urgent: Set<string>, said: Array<{ ids: string[]; back?: { finished: number } }>, held: string[], isTaken: boolean, opening: Opening
const waits = (): Waits[] => open.map((id) => ({ id, topic: topics[id], agent: id }))
const start = (): Opening => opening = openOpening({
  waits, isUrgent: (id) => urgent.has(id), around: () => around, begun: () => begun as Begun,
  begin: async (ids, back) => {
    if (!isTaken) return undefined
    said.push({ ids, ...(back && { back }) })
    begun = { ...begun, asked: new Set([...begun.asked, ...ids]), at: Date.now(), times: begun.times + 1 }
    return ids
  },
  held: (id, why) => { held.push(`${id}: ${why}`) },
})
const opens = (id: string): void => { open.push(id); opening.changed() }
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  open = []
  around = { pro: true, quiet: false, locked: false, there: true, isTalking: false, endedAt: 0 }
  begun = { asked: new Set(), at: 0, busyUntil: 0, times: 0 }
  urgent = new Set()
  said = []
  held = []
  isTaken = true
  start()
})
afterEach(() => { opening.close(); vi.useRealTimers() })

describe('Chief begins a talk', () => {
  it('as a decision opens, once for all that open within twenty seconds, and never again for those', async () => {
    opens('a')
    await pass(15_000)
    expect(said).toEqual([])
    opens('b')
    await pass(5_100)
    expect(said).toEqual([{ ids: ['a', 'b'] }])
    await pass(60 * 60_000)
    opening.poke()
    await pass(60 * 60_000)
    expect(said).toHaveLength(1)
  })

  it('for none that was there as Chief started, and for none that was over before', async () => {
    opening.close()
    open = ['a']
    start()
    opening.changed()
    opens('b')
    await pass(10_000)
    open = ['a']
    opening.changed()
    await pass(60_000)
    expect(said).toEqual([])
  })

  it.each([
    ['no Pro is there', { pro: false }], ['the Pro is set quiet', { quiet: true }], ['the computer is locked', { locked: true }], ['they are away', { there: false }], ['they are talking', { isTalking: true }],
  ] as const)('not while %s, and once that is over', async (why, is) => {
    around = { ...around, ...is }
    opens('a')
    await pass(20_100)
    expect(said).toEqual([])
    expect(held).toEqual([`a: ${why}`])
    around = { pro: true, quiet: false, locked: false, there: true, isTalking: false, endedAt: 0 }
    opening.poke()
    // A moment, for it to be known that they came back.
    await pass(1_900)
    expect(said).toEqual([])
    await pass(200)
    expect(said).toEqual([{ ids: ['a'] }])
  })

  it('not within a minute of a talk, nor twice in ten minutes unless it is urgent, nor for an hour after "later"', async () => {
    around.endedAt = Date.now()
    opens('a')
    await pass(59_000)
    expect(said).toEqual([])
    await pass(1_100)
    expect(said).toHaveLength(1)
    opens('b')
    await pass(9 * 60_000)
    expect(said).toHaveLength(1)
    expect(held.at(-1)).toBe('b: Chief began a talk less than ten minutes ago')
    await pass(60_000)
    expect(said).toHaveLength(2)
    urgent.add('c')
    opens('c')
    await pass(20_100)
    expect(said).toHaveLength(3)
    begun.busyUntil = Date.now() + BUSY_MS
    topics.d = 'Launch mail'
    urgent.add('d')
    opens('d')
    await pass(BUSY_MS - 1_000)
    expect(said).toHaveLength(3)
    await pass(2_000)
    expect(said).toHaveLength(4)
  })

  it('has said nothing where the Pro did not take it, and tries again', async () => {
    isTaken = false
    opens('a')
    await pass(20_100)
    expect(held).toEqual(['a: the Pro did not take it'])
    isTaken = true
    await pass(60_100)
    expect(said).toEqual([{ ids: ['a'] }])
  })

  it('as they come back to something new, at once, and not when nothing came up', async () => {
    opening.back([], 0)
    await pass(1_000)
    expect(said).toEqual([])
    around.pro = false
    opens('a')
    opens('b')
    await pass(30_000)
    around.pro = true
    opening.back(['a', 'b'], 1)
    await pass(10)
    expect(said).toEqual([{ ids: ['a', 'b'], back: { finished: 1 } }])
    begun.at = 0
    opening.back(['a'], 2)
    await pass(10)
    expect(said[1]).toEqual({ ids: [], back: { finished: 2 } })
  })
})

describe('the words it begins with', () => {
  const [one, two, three] = [1, 2, 3].map((n) => ['a', 'b', 'c'].slice(0, n).map((id) => ({ id, topic: topics[id], agent: id })))
  it('are warm and short, name what it is about, and are never the same twice in a row', () => {
    expect(openingSaid(one, { times: 0, tongue: 'en' })).toBe("Hey, got a minute? It's about camera prices.")
    expect(openingSaid(three, { times: 0, tongue: 'en' })).toBe('Got a minute? Three things, camera prices first.')
    expect(openingSaid(two, { times: 0, isBack: true, tongue: 'en' })).toBe('Welcome back. Two things came up. Got a minute?')
    expect(openingSaid([], { times: 0, finished: 2, isBack: true, tongue: 'en' })).toBe('Welcome back. Two things you asked for are done. Want to hear?')
    expect(openingSaid(one, { times: 0, tongue: 'vi' })).toBe('Rảnh một phút không? Về Camera prices.')
    for (const tongue of ['en', 'vi'] as const) for (const all of [one, three]) for (const isBack of [false, true]) for (let times = 0; times < 6; times++) {
      const said = openingSaid(all, { times, isBack, tongue })
      expect(said.length, said).toBeLessThanOrEqual(80)
      expect(said).not.toBe(openingSaid(all, { times: times + 1, isBack, tongue }))
      expect(said).toMatch(/\?/)
    }
  })

  it('are answered with yes, what is it, or later', () => {
    for (const words of ['yes', 'sure', 'yeah what is it', "what's up", 'go on', 'tell me', 'Mhmm', 'about what?', 'ừ nói đi', 'gì vậy', 'có', 'nghe nè']) { expect(wantsIt(words), words).toBe(true); expect(isBusy(words), words).toBe(false) }
    for (const words of ['later', 'not now', "I'm busy", 'no', "I'm in a meeting", 'give me ten minutes', 'để sau nhé', 'đang bận', 'lát nữa']) { expect(isBusy(words), words).toBe(true); expect(wantsIt(words), words).toBe(false) }
    for (const words of ['how is Site', 'tell Docs to wait', 'hmm']) { expect(wantsIt(words), words).toBe(false); expect(isBusy(words), words).toBe(false) }
  })
})

describe('an answer to "Got a minute?", as people speak', () => {
  const GO = [
    'hi', 'Hi.', 'hello', 'hey', 'yo', 'hey there', 'hi chief', 'yeah?', 'yes?', 'yeah', 'yep', 'sure', 'ok', 'okay go', 'alright', 'mhm', 'uh-huh', 'huh?', 'hm?', 'what', 'what is it', "what's up", 'what now', 'what about it', 'about what', 'go', 'go on', 'go ahead', 'shoot', 'tell me', 'talk to me', "I'm here", "I'm listening", 'all ears', "let's hear it", 'say it',
    'make it quick', 'quickly', 'fine', 'come on', 'good morning', 'hi how are you', 'yeah what is it', 'hello yeah go ahead', 'sure what have you got', 'I have a minute', 'one minute, go', 'now is good', 'why not', 'oh hi', 'oh yeah?', 'what do you need', 'what happened', 'yes chief', 'okay okay go on', 'speak', "I'm back", 'right here', 'sup', 'im here now',
    'alo', 'a lô', 'ơi', 'gì', 'gì đó', 'gì vậy', 'gì thế em', 'sao', 'sao em', 'có gì không', 'có chuyện gì', 'chuyện gì đó', 'nói đi', 'nói đi em', 'nói nghe', 'nói lẹ đi', 'nghe nè', 'anh nghe', 'anh nghe đây', 'anh đây', 'dạ', 'ừ', 'ừ nói đi', 'ờ', 'được', 'rảnh', 'rảnh nè', 'có', 'kể đi', 'chào em', 'hả', 'vụ gì', 'về cái gì', 'cái gì đó', 'ơi gì vậy em', 'ok nói luôn đi', 'alo nghe nè', 'anh về rồi', 'anh về rồi nè',
  ]
  const NOT = [
    'later', 'not now', 'maybe later', 'not right now', "I'm busy", 'busy', 'kind of busy right now', 'in a meeting', "I'm in a meeting", "sorry I'm on a call", 'on the phone', "I'm driving", "can't talk", "I can't right now", 'no time', 'no', 'nope', 'no thanks', 'not a good time', 'bad time', 'another time', 'come back later', 'ask me later', 'give me ten minutes', 'in an hour', 'after lunch', 'not today', 'tomorrow', 'hi not now', 'yeah later', 'no not now', 'leave me alone', 'be quiet', 'stop', 'shh', "I'm eating",
    'để sau', 'để sau đi', 'lát nữa', 'lát nữa nha em', 'chút nữa', 'bận', 'đang bận', 'anh đang bận', 'bận rồi', 'đang họp', 'anh đang họp', 'đang nghe điện thoại', 'đang lái xe', 'không', 'không rảnh', 'chưa rảnh', 'thôi', 'khỏi', 'để mai', 'mai đi', 'khi khác', 'lúc khác', 'im đi', 'giờ không được', 'chưa được', 'alo đang bận', 'đang ăn',
  ]
  it.each(GO)('"%s" is to go on', (words) => { expect([wantsIt(words), isBusy(words)]).toEqual([true, false]) })
  it.each(NOT)('"%s" is not now', (words) => { expect([wantsIt(words), isBusy(words)]).toEqual([false, true]) })
  it.each([
    'is Shelf busy', 'how is Porch', 'tell Porch to wait', 'hmm', 'uh', '', 'the later version', 'what is the weather', 'what is it about the price that is wrong', 'who is there', 'stop Porch', 'no go on', 'he is in a meeting', 'hello this is about the printer', 'go to the shop', 'what is waiting', 'yes and tell Porch to stop',
    'Shelf bận không', 'nó đang làm gì', 'có gì chờ không', 'bảo Porch dừng', 'mai trời mưa', 'nói Porch dừng lại', 'gì mà lâu vậy',
  ])('"%s" is neither', (words) => { expect([wantsIt(words), isBusy(words)]).toEqual([false, false]) })
})

describe('until when they want none of it', () => {
  const NOW = new Date(2026, 11, 29, 14, 0).getTime(), minutes = (words: string): number => Math.round((busyUntil(words, NOW) - NOW) / 6_000) / 10
  it('is their own time, two minutes for "hold on", and an hour for "later"', () => {
    for (const [words, n] of [
      ['five minutes', 5], ['give me ten minutes', 10], ['half an hour', 30], ['in twenty minutes', 20], ['just five more minutes', 5], ['an hour', 60], ['5 phút nữa', 5], ['cho anh mười phút', 10], ['nửa tiếng nữa', 30],
      ['one second', 2], ['hold on', 2], ['wait', 2], ['just a moment', 2], ["I'll be right back", 2], ['yeah one sec', 2], ['chờ chút', 2], ['đợi xíu', 2],
      ['later', 60], ['not now', 60], ['busy', 60], ['no', 60], ["I'm in a meeting", 60], ['để sau', 60],
    ] as const) { expect(minutes(words), words).toBe(n); expect(isBusy(words), words).toBe(true); expect(wantsIt(words), words).toBe(false) }
  })
  it('and a yes with a condition is a yes, a "not really" a no', () => {
    for (const words of ['yes but make it short', 'I guess', 'only if it is quick', 'yeah, make it quick', 'one minute', 'nói nhanh thôi']) expect([wantsIt(words), isBusy(words)], words).toEqual([true, false])
    for (const words of ['not really', 'I do not have time', "I don't have time right now", "I'd rather not"]) expect([wantsIt(words), isBusy(words)], words).toEqual([false, true])
    for (const words of ['wait until Monday', 'the page is back', 'tell Docs to wait', 'is it ready', 'five new pages']) expect(isWait(words), words).toBe(false)
  })
})
