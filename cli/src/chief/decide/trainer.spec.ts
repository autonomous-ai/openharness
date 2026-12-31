import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecideAccess, Decision, Step, Trace } from '../types.js'
import { none } from '../shared/book.js'
import { isDue, momentOf, openTrainer, packed, type Trainer } from './trainer.js'

/** The calls of somebody who does not exist, one an hour. */
const HOUR = 60 * 60_000
const at = (hour: number): string => new Date(Date.parse('2026-12-01T00:00:00.000Z') + hour * HOUR).toISOString()
const call = (n: number, more: Partial<Decision> = {}): Decision => ({
  id: `p2-${n}`, t: at(n), called: at(n), kind: 'design', agent: 'secret-agent', machine: 'm1', message: 0, question: `Which colour for part ${n}?`, options: ['Blue', 'White'], facts: [], spoken: '', pick: -1, why: '', by: 'm',
  call: n % 2, words: 'blue', how: 'typed', imported: true, read: 0.97, ...more,
})
const many = (count: number, from = 0): Decision[] => Array.from({ length: count }, (_, n) => call(from + n))
const until = async (is: () => boolean): Promise<void> => { for (let i = 0; i < 400 && !is(); i++) await new Promise((done) => setTimeout(done, 5)); expect(is()).toBe(true) }

describe('when it learns', () => {
  /** Ten in the morning, here: the night that began at three is over. */
  const morning = (() => { const day = new Date('2027-01-20T12:00:00'); day.setHours(10); return day.getTime() })()
  const last = (hoursAgo: number, calls: number): Parameters<typeof isDue>[1] => ({ ready: true, learning: false, at: new Date(morning - hoursAgo * HOUR).toISOString(), calls, newest: at(calls - 1) })
  const never = { ready: false, learning: false }
  it.each<[string, Decision[], Parameters<typeof isDue>[1], boolean, boolean]>([
    ['the first time, while Chief looks back: with enough to be better', many(300), never, false, true],
    ['not before', many(299), never, false, false],
    ['and where there are no more, with what there is', many(100), never, true, true],
    ['but not with next to nothing', many(99), never, true, false],
    ['again with half as many more, by day too', many(450), last(2, 300), false, true],
    ['not with fewer', many(449), last(2, 300), false, false],
    ['a night later with a few more', many(330), last(9, 300), true, true],
    ['once a night', many(330), last(6, 300), true, false],
    ['not where next to nothing is new', many(319), last(9, 300), true, false],
    ['where it had learned from more, with what they decided since then', [...many(500, 500), ...many(20, 2_500)], last(9, 2_439), true, true],
    ['and not without that', many(500, 500), last(9, 2_439), true, false],
    ['never within an hour of the last time, whatever came of that', many(600), last(0.5, 0), false, false],
    ['by day however many it learned from', many(9_000), last(2, 6_000), false, true],
    ['and not with fewer than half as many more', many(8_999), last(2, 6_000), true, false],
    // Its server sets some aside, as an answer that was given again, and of far too many it is sent the newest: held against those it would learn every hour.
    ['by how many were known then, not how many of these were of use', many(9_000), { ...last(2, 4_000), knew: 9_000, newest: at(8_979) }, true, false],
    ['again with half as many more than were known', many(9_000), { ...last(2, 4_000), knew: 6_000, newest: at(8_979) }, true, true],
    ['by night too', many(9_000), { ...last(9, 4_000), knew: 9_000, newest: at(8_999) }, true, false],
    ['and by night older ones count that were read since', many(9_020), { ...last(9, 4_000), knew: 9_000, newest: at(9_019) }, true, true],
  ])('%s', (_, calls, state, isAll, is) => { expect(isDue(calls, state, { isAll }, morning)).toBe(is) })

  // Read anew there may be fewer than it had learned from.
  it.each<[string, number, number, { ended: number; sent?: number }, boolean]>([
    ['with fewer than before, where it learned before that', 200, 3, { ended: 2 }, true], ['not where it learned since', 200, 2, { ended: 3 }, false],
    ['where it was sent them before that and learned after it', 200, 2, { ended: 2.1, sent: 2.5 }, true], ['not where it was sent them since', 200, 1.5, { ended: 2.1, sent: 2 }, false],
    ['not within the hour', 200, 0.9, { ended: 0.5 }, false], ['nor with next to nothing', 99, 3, { ended: 2 }, false],
  ])('once more as the look back ended: %s', (_, count, learned, { ended, sent }, is) => {
    const ago = (hours: number): string => new Date(morning - hours * HOUR).toISOString()
    expect(isDue(many(count), last(learned, 300), { isAll: true, ended: ago(ended), ...(sent !== undefined && { sent: ago(sent) }) }, morning)).toBe(is)
  })

  // As serve.py says it after a run that failed: when, and of an earlier one what it had learned from.
  it.each<[string, number, object]>([['the first', 400, { calls: 0, newest: null, failed: true }], ['a later one', 600, { calls: 300, newest: at(299), failed: true }]])('a night that failed, %s, is tried again the next night and not each hour', (_, count, last) => {
    const calls = many(count)
    let state: Parameters<typeof isDue>[1] = never, nights = 0
    for (let hour = 0; hour < 24; hour++) {
      const now = morning + hour * (HOUR + 60_000)
      if (isDue(calls, state, { isAll: true }, now)) { nights++; state = { ready: false, learning: false, at: new Date(now + 10 * 60_000).toISOString(), ...last } }
    }
    expect(nights).toBe(2)
  })
})

describe('what it is sent', () => {
  const ABOUT = { zone: 'Asia/Tokyo', knew: 7 }
  const linesOf = async (file: string, calls: Decision[]): Promise<object[]> => (JSON.parse(gunzipSync(await packed(file, calls, ABOUT)).toString('utf8')) as { calls: object[] }).calls
  const fileOf = (calls: Decision[]): string => calls.map((one) => JSON.stringify({ on: 'aaaaaaaa', n: 1, w: one.t, ...one })).join('\n')
  it('says whose hours these are and how many were known, also with no line of theirs', async () => {
    expect(JSON.parse(gunzipSync(await packed('', [call(1)], ABOUT)).toString('utf8'))).toEqual({ ...ABOUT, calls: [] })
  })
  // The same process talks with them. The best of a few, as another program may have the computer in the middle of one.
  it('is made while everything else goes on', async () => {
    const calls = many(10_000).map((one) => ({ ...one, facts: ['It is printed on Friday, in two parts. '.repeat(30)] })), file = fileOf(calls)
    let best = Infinity
    for (let n = 0; n < 8 && best >= 30; n++) {
      let last = performance.now(), longest = 0
      const beat = (): void => { const now = performance.now(); longest = Math.max(longest, now - last); last = now }
      const timer = setInterval(beat, 1)
      expect((await packed(file, calls, ABOUT)).length).toBeGreaterThan(100_000)
      beat()
      clearInterval(timer)
      best = Math.min(best, longest)
    }
    expect(best).toBeLessThan(30)
  })
  it('is all that was written of these calls, and nothing that it does not learn from', async () => {
    const asked = { ...call(1), call: undefined, words: undefined, how: undefined, called: undefined, about: 'secret', on: 'aaaaaaaa', n: 4, w: at(1) }
    const file = [asked, { ...call(1), sent: [{ agent: 'secret', ok: true }] }, call(2, { question: 'Delete the old one?' }), { ...call(3), call: undefined, how: undefined }].map((line) => JSON.stringify({ on: 'aaaaaaaa', n: 1, w: at(1), ...line })).join('\n')
    const lines = await linesOf(`${file}\n{"half`, [call(1), call(2)]) as Array<Partial<Decision>>
    expect(lines.map(({ id, call: its }) => [id, its])).toEqual([['p2-1', undefined], ['p2-1', 1], ['p2-2', 0]])
    expect(lines[0]).not.toHaveProperty('final')
    expect(JSON.stringify(lines)).not.toMatch(/secret/)
    expect(lines[1]).toMatchObject({ t: at(1), called: at(1), words: 'blue', read: 0.97, imported: true })
  })
  it('fits what the route takes once it is packed, in whatever letters they write', async () => {
    // As dense as a language gets: 2,000 letters of three bytes each, one like any other.
    let at_ = 1
    const letters = (count: number): string => Array.from({ length: count }, () => String.fromCodePoint(0x4e00 + (at_ = (at_ * 48_271) % 2_147_483_647) % 2_000)).join('')
    const calls = Array.from({ length: 3_000 }, (_, n) => call(n, { facts: [letters(3_000)] })), file = fileOf(calls)
    const lines = await linesOf(file, calls)
    expect(lines.length).toBeGreaterThan(1_200)
    expect((await packed(file, calls, ABOUT)).length).toBeLessThan(8 * 1024 * 1024)
  })
  it('is all of them, many years of the most that anybody decides', async () => {
    const calls = many(25_000).map((one) => ({ ...one, facts: ['x'.repeat(1_400)] })), file = fileOf(calls)
    expect(await linesOf(file, calls)).toHaveLength(25_000)
  })
  it('says which of them they made after they had Chief\'s pick', async () => {
    const file = [call(1, { afterView: true }), call(2)].map((one) => JSON.stringify({ on: 'aaaaaaaa', n: 1, w: one.t, ...one })).join('\n')
    expect((await linesOf(file, [call(1), call(2)]) as Decision[]).map(({ afterView }) => afterView)).toEqual([true, undefined])
  })
  it('is the newest, where all of them are too much', async () => {
    const calls = many(300).map((one) => ({ ...one, facts: ['x'.repeat(60_000), 'x'.repeat(200_000)] })), file = fileOf(calls)
    const lines = await linesOf(file, calls) as Decision[]
    expect(Buffer.byteLength(JSON.stringify(lines))).toBeLessThan(64_000_000)
    expect([lines.length > 200, lines.length < 300, lines.at(-1)!.id]).toEqual([true, true, 'p2-299'])
  })
})

describe('at work', () => {
  /** Its server as Chief has it: where it stands, or that it cannot be asked. */
  let folder: string, asked: Array<{ what: string; body?: { zone: string; knew: number; calls: Decision[] } }>, state: object, fails: Error | undefined
  let calls: Decision[], isOver: boolean, ended: string | undefined, changed: () => void, logs: string[], steps: Array<Partial<Step>>, trainer: Trainer | undefined
  /** When they had everything forgotten. */
  let forgot: string | undefined
  let decide: DecideAccess
  const answers: DecideAccess = async (what, body) => {
    asked.push({ what, ...(body && { body: JSON.parse(gunzipSync(body as Buffer).toString('utf8')) as { zone: string; knew: number; calls: Decision[] } }) })
    if (fails) throw fails
    if (what === 'forget') state = { ready: false, learning: false }
    if (what === 'calls') state = { ...state, learning: true }
    return state
  }
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'chief-trainer-'))
    decide = answers; asked = []; fails = undefined; forgot = undefined; state = { ready: false, learning: false }; calls = []; isOver = false; ended = undefined; logs = []; steps = []; trainer = undefined; changed = () => {}
  })
  afterEach(async () => { await trainer?.close(); rmSync(folder, { recursive: true, force: true }); vi.useRealTimers() })
  const has = (more: Decision[]): void => { calls = more; writeFileSync(join(folder, 'decisions.jsonl'), calls.map((one, n) => `${JSON.stringify({ on: 'aaaaaaaa', n: n + 1, w: one.t, ...one })}\n`).join('')); changed() }
  const open = (againMs = 10, now = () => Date.parse('2027-01-20T03:00:00.000Z')): void => {
    trainer = openTrainer({ book: { folder, forgot: forgot === undefined ? undefined : { w: forgot, have: none() } }, decisions: { all: () => [], past: () => calls, follow: (told) => { changed = () => told([]); return () => { changed = () => {} } } }, past: { isOver: () => isOver, ended: () => ended }, decide, log: (line) => logs.push(line), trace: ((step) => { steps.push(step); return 's' }) as Trace, now, againMs })
  }
  const sent = () => asked.filter(({ what }) => what === 'calls')

  it('sends nothing where it was stopped before the server has said how it stands', async () => {
    let reply!: (state: object) => void
    decide = async (what) => { asked.push({ what }); return new Promise((done) => { reply = done }) }
    has(many(300))
    open()
    await until(() => asked.length === 1)
    const stopped = trainer!.close()
    reply({ ready: false, learning: false })
    await stopped
    expect(asked.map(({ what }) => what)).toEqual(['state'])
  })

  it('looks once more where looking back is over just as a round ends, and does not wait for a next decision', async () => {
    has(many(120))
    // The round finds that Chief still looks back; that is over, and told, before the round itself is.
    let isAsked = false
    trainer = openTrainer({ book: { folder, forgot: undefined }, decisions: { all: () => [], past: () => calls, follow: () => () => {} }, decide, log: (line) => logs.push(line), trace: (() => 's') as Trace, now: () => Date.parse('2027-01-20T03:00:00.000Z'), againMs: 10_000,
      past: { isOver: () => {
        if (!isAsked) { isAsked = true; queueMicrotask(() => { isOver = true; trainer!.look() }) }
        return isOver
      }, ended: () => undefined } })
    await until(() => sent().length === 1)
    expect(sent()[0]!.body!.calls).toHaveLength(120)
  })

  it('learns once more as looking back has ended, with fewer than before, and not twice', async () => {
    let now = Date.parse('2027-01-20T12:00:00.000Z')
    state = { ready: true, learning: false, at: new Date(now - 2 * HOUR).toISOString(), calls: 300, knew: 300, newest: at(299) }
    has(many(200))
    open(10, () => now)
    await until(() => asked.length === 1)
    expect(sent()).toEqual([])
    isOver = true
    ended = new Date(now).toISOString()
    now += 1_000
    trainer!.look()
    await until(() => sent().length === 1)
    expect(sent()[0]!.body!.calls).toHaveLength(200)
    // It says when it had learned by a clock of its own, which may be behind.
    state = { ready: true, learning: false, at: new Date(now - 60_000).toISOString(), calls: 200, knew: 200, newest: at(199) }
    await until(() => logs.some((line) => /it learned from 200 calls/.test(line)))
    now += 2 * HOUR
    trainer!.look()
    await new Promise((done) => setTimeout(done, 40))
    expect(sent()).toHaveLength(1)
  })
  it('learns once more too where it was under way as looking back ended, sent by a Chief that has started anew since', async () => {
    let now = Date.parse('2027-01-20T12:00:00.000Z')
    state = { ready: true, learning: true, since: new Date(now - 60_000).toISOString(), at: new Date(now - 9 * HOUR).toISOString(), calls: 300, knew: 300, newest: at(299) }
    isOver = true
    ended = new Date(now).toISOString()
    has(many(200))
    open(10, () => now)
    await until(() => asked.length > 1)
    now += 10 * 60_000
    state = { ready: true, learning: false, at: new Date(now).toISOString(), calls: 300, knew: 300, newest: at(299) }
    await until(() => logs.some((line) => /it learned from 300 calls/.test(line)))
    now += 2 * HOUR
    trainer!.look()
    await until(() => sent().length === 1)
    expect(sent()[0]!.body!.calls).toHaveLength(200)
  })

  it('learns as soon as there is enough, says what came of it, and asks nobody anything', async () => {
    open(10_000)
    await until(() => asked.length === 1)
    expect(asked[0]).toEqual({ what: 'state' })
    has(many(299))
    await new Promise((done) => setTimeout(done, 30))
    expect(asked).toHaveLength(1)
    has(many(300))
    await until(() => sent().length === 1)
    expect(sent()[0]!.body!.zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
    expect(sent()[0]!.body!.calls).toHaveLength(300)
    // What it says back is held against as many as are known the next time.
    expect(sent()[0]!.body!.knew).toBe(300)
    // While it learns nothing is sent, whatever is new.
    has(many(700))
    await new Promise((done) => setTimeout(done, 30))
    expect(sent()).toHaveLength(1)
  })
  it('is not sent all of it each hour by a server that says not how many were known', async () => {
    has(many(600))
    let hour = 0
    open(5, () => Date.parse('2027-01-20T10:00:00.000Z') + hour * HOUR)
    await until(() => sent().length === 1)
    // An older one, which could use 300 of them.
    const learned = (): void => { state = { ready: true, learning: false, at: new Date(Date.parse('2027-01-20T10:00:00.000Z') + hour * HOUR).toISOString(), calls: 300, newest: at(599) } }
    learned()
    await until(() => steps.length === 1)
    hour = 2
    has(many(899))
    await new Promise((done) => setTimeout(done, 30))
    expect(sent()).toHaveLength(1)
    has(many(900))
    await until(() => sent().length === 2)
    // And one that has nothing of them is sent all.
    hour = 4
    state = { ready: false, learning: false }
    await until(() => sent().length === 3)
  })
  it('sees when it has learned', async () => {
    has(many(300))
    open()
    await until(() => sent().length === 1)
    state = { ready: true, learning: false, at: '2027-01-20T02:59:00.000Z', calls: 300, newest: at(299), right: 98, of: 120, recalled: 93, alone: null }
    await until(() => steps.length === 1)
    expect(steps[0]).toEqual({ kind: 'think', title: 'Your own model learned from 300 of your calls: 98 right of 120 it had not seen, 93 without it' })
    expect(logs).toEqual(['[chief] their own model: it learns from 300 calls', '[chief] their own model: it learned from 300 calls, right 98 of 120, recalling 93, in use'])
    expect(sent()).toHaveLength(1)
  })
  it('says of a night that failed that nothing was learned, not that it learned from none', async () => {
    has(many(300))
    open()
    await until(() => sent().length === 1)
    state = { ready: false, learning: false, at: '2027-01-20T02:59:00.000Z', calls: 0, newest: null, failed: true }
    await until(() => steps.length === 1)
    expect(steps[0]).toEqual({ kind: 'think', title: 'Your own model could not learn from your calls this time. It tries again tonight' })
    expect(logs.at(-1)).toBe('[chief] their own model: a night failed, and is tried again the next one')
  })
  it('says once that it cannot be asked, tries again by itself, and sends no word of theirs into the log', async () => {
    has(many(300))
    fails = Object.assign(new Error('its words'), { code: 'HTTP_404' })
    open(5)
    await until(() => asked.length >= 3)
    expect(logs).toEqual(['[chief] their own model: it could not be asked (HTTP_404)'])
    fails = undefined
    await until(() => sent().length === 1)
    expect(logs.join()).not.toMatch(/colour|blue/)
  })
  it('sends all of them again after ten minutes at most, each time at another moment, for as long as too many send theirs at once', async () => {
    has(many(300))
    const again = 40, waited: number[] = [], real = setTimeout, before = decide
    let full = 6
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((what: () => void, ms: number) => { if (ms > 1 && ms < 100 * again) waited.push(ms); return real(what, ms > 1 && ms < 100 * again ? 1 : ms) }) as typeof setTimeout)
    try {
      trainer = openTrainer({
        book: { folder, forgot: undefined }, decisions: { all: () => [], past: () => calls, follow: () => () => {} }, past: { isOver: () => true, ended: () => undefined }, againMs: again, now: () => Date.parse('2027-01-20T03:00:00.000Z'),
        decide: async (what, ...rest) => { if (what === 'calls' && full-- > 0) throw Object.assign(new Error('its words'), { code: 'HTTP_429' }); return before(what, ...rest) }, log: (line) => { logs.push(line) }, trace: (() => 's') as Trace,
      })
      while (!sent().length) await new Promise((done) => setImmediate(done))
    } finally { vi.mocked(setTimeout).mockRestore() }
    const waits = waited.slice(0, 6)
    expect([waits.length, Math.min(...waits) >= again / 2, Math.max(...waits) <= again, new Set(waits).size > 1]).toEqual([6, true, true, true])
    expect(sent()[0]!.body!.calls).toHaveLength(300)
  })
  it('makes nothing of an answer that says not where it stands', async () => {
    has(many(300))
    state = { hello: 'there' }
    open(5)
    await until(() => asked.length >= 2)
    expect([sent(), logs]).toEqual([[], ['[chief] their own model: it could not be asked (TypeError)']])
  })
  it.each<[string, object, boolean]>([
    ['what it learned from is all from before', { ready: true, learning: false, at: at(500), calls: 300, newest: at(400) }, true],
    ['it learned from what they decided since then', { ready: true, learning: false, at: at(500), calls: 300, newest: at(402) }, false],
    ['it learns from what came before that', { ready: false, learning: true, since: at(400) }, true],
    ['it learns from what came in the same minutes, and its clock may be another', { ready: false, learning: true, since: new Date(Date.parse(at(401)) + 5 * 60_000).toISOString() }, true],
    ['it learns from what came long after that', { ready: true, learning: true, since: at(402), at: at(500), calls: 300, newest: at(402) }, false],
    // One that was away may have them still, and nobody else would ever tell it.
    ['it knows nothing of them', { ready: false, learning: false }, true],
  ])('has it forgotten what they had Chief forget, where %s', async (_, stands, isTold) => {
    forgot = at(401)
    state = stands
    open(10_000)
    await until(() => asked.length === (isTold ? 2 : 1))
    await new Promise((done) => setTimeout(done, 20))
    expect(asked.map(({ what }) => what)).toEqual(['state', ...(isTold ? ['forget'] : [])])
    expect(logs).toEqual(isTold ? ['[chief] their own model: forgotten, as the person said'] : [])
  })
  it('has it forgotten once, however far this computer\'s clock is ahead', async () => {
    forgot = at(401 + 48)
    has(many(300, 500))
    open(5)
    await until(() => sent().length === 1)
    // It learns, by its own clock, from what came two days before they had it forget.
    state = { ready: false, learning: true, since: at(401) }
    const before = asked.length
    await until(() => asked.length > before + 5)
    expect(asked.map(({ what }) => what).filter((what) => what !== 'state')).toEqual(['forget', 'calls'])
  })
  it('goes on asking until that is done, and sends nothing of theirs before', async () => {
    forgot = at(401)
    has(many(300, 500))
    state = { ready: true, learning: false, at: at(300), calls: 300, newest: at(299) }
    let away = 3
    const before = decide
    trainer = openTrainer({
      book: { folder, forgot: { w: forgot, have: none() } }, decisions: { all: () => [], past: () => calls, follow: () => () => {} }, past: { isOver: () => true, ended: () => undefined }, againMs: 5, now: () => Date.parse('2027-01-20T03:00:00.000Z'),
      decide: async (what, ...rest) => { if (what === 'forget' && away-- > 0) throw Object.assign(new Error('away'), { code: 'HTTP_503' }); return before(what, ...rest) }, log: (line) => { logs.push(line) }, trace: ((step) => { steps.push(step); return 's' }) as Trace,
    })
    await until(() => sent().length === 1)
    expect(asked.map(({ what }) => what).filter((what) => what !== 'state')).toEqual(['forget', 'calls'])
    expect(sent()[0]!.body!.calls).toHaveLength(300)
  })
  it('asks once a night where it stands, and sends all of it again where its server knows nothing of them any more', async () => {
    vi.useFakeTimers({ now: new Date('2027-01-20T12:00:00') })
    has(many(300))
    // Nothing is new since it learned, so by day there is nothing to ask.
    state = { ready: true, learning: false, at: new Date('2027-01-20T03:20:00').toISOString(), calls: 300, newest: many(300).at(-1)!.called }
    open(600_000, Date.now)
    await vi.advanceTimersByTimeAsync(14 * HOUR)
    expect(asked).toEqual([{ what: 'state' }])
    state = { ready: false, learning: false }
    await vi.advanceTimersByTimeAsync(3 * HOUR)
    await vi.waitFor(() => { expect(sent()).toHaveLength(1) })
    expect([asked.map(({ what }) => what).slice(0, 3), sent()[0]!.body!.calls.length]).toEqual([['state', 'state', 'calls'], 300])
  })
  it('has its night at another moment than others, and one each day', async () => {
    const all = Array.from({ length: 200 }, (_, n) => momentOf(`/chief/${n}`))
    expect([Math.min(...all) < HOUR / 20, Math.max(...all) > HOUR * 19 / 20, Math.max(...all) < HOUR]).toEqual([true, true, true])
    vi.useFakeTimers({ now: new Date('2027-01-20T12:00:00') })
    open(600_000, Date.now)
    const nights: string[] = []
    await vi.advanceTimersByTimeAsync(1)
    for (let minute = 0; minute < 3 * 24 * 60; minute++) {
      const before = asked.length
      await vi.advanceTimersByTimeAsync(60_000)
      if (asked.length > before) nights.push(`${new Date().getDate()} ${new Date().getHours()}:${new Date().getMinutes()}`)
    }
    const minute = Math.floor(momentOf(folder) / 60_000) + 1, at_ = minute < 60 ? `3:${minute}` : '4:0'
    expect(nights).toEqual(['21', '22', '23'].map((day) => `${day} ${at_}`))
  })
})
