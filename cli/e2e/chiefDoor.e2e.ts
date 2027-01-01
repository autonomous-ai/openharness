/**
 * The talk runs on a model that is not ours (model.ts), and somebody waits for each of its answers. Where it refuses, never answers, falls silent or breaks
 * off, ours answers that very question, soon, and the next ones at once; after a minute the other is asked again. What they stop themselves says nothing of
 * it. What they decide goes all the same. The way in between is brain/door.ts. The world of chief.e2e.ts, with a clock that is moved on.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { Book } from '../src/chief/shared/book.js'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { ChiefRelay } from './harness/chiefRelay.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** It is waited for so long (door.ts LATE_MS), and what else an answer takes comes on top. */
const LATE_MS = 5_000, ELSE_MS = 4_000

describe.skipIf(!REAL_CLAUDE)('The model of the talk is not ours', () => {
  let world: ChiefWorld, site: string, asked = 0
  const story = new StoryMind()
  beforeAll(async () => {
    world = await ChiefWorld.start({ clock: true })
    // Who answered, and what: so that it tells.
    world.relay.mind = (look) => {
      const n = look.session === 'talk' && !look.results.length ? [...look.asked.matchAll(/^They said: "How many orders came in on day (\d+)/gm)].at(-1)?.[1] : undefined
      return n ? [`<say>${look.isElsewhere ? 'Theirs' : 'Ours'} says ${n}.</say>`] : story.mind(look)
    }
    site = await world.agent('site')
    await world.plug()
    world.pro.setQuiet(true)
  }, 200_000)
  // Each begins with the other model there, and none that has just failed.
  beforeEach(async () => { world.relay.elsewhere = undefined; world.relay.hasNoRoom = false; world.pro.hangUp(); await aMinute() })
  afterAll(async () => { await world?.close() })
  /** A minute goes by. A clock that moves on so far is one of a computer that slept: it opens its cable anew, and what is said meanwhile it never hears. */
  const aMinute = async (): Promise<void> => { world.later(61_000); await sleep(4_000); await until('Chief to be there', () => world.pro.dial.messages.findLast((m) => m.t === 'chief.ready' || m.t === 'chief.gone')?.t === 'chief.ready' || null, 30_000, 50) }
  const failure = () => onTestFailed(() => { console.log(`---- heard\n${world.pro.heard.slice(-6).map(({ text }) => text).join('\n')}\n---- why\n${world.why(8)}\n---- log\n${world.log.split('\n').filter((line) => /door|talk:|cable: chief/.test(line)).slice(-16).join('\n')}`) })
  /** They ask, and what they hear to it, and after how long. */
  const ask = async (words?: string): Promise<{ heard: string; ms: number; n: number }> => {
    const { pro } = world, n = ++asked
    if (!pro.isListening) pro.touch()
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    const since = pro.heard.length, from = Date.now()
    world.tell(words ?? `How many orders came in on day ${n}?`)
    await until('an answer', () => pro.heard.length > since || null, 60_000, 10).catch(() => {})
    const ms = Date.now() - from
    await sleep(900)
    return { heard: pro.heard.slice(since).map(({ text }) => text).join(' | '), ms, n }
  }

  it('is asked first, and answers', async () => {
    failure()
    const { heard, ms, n } = await ask()
    expect(heard).toBe(`Theirs says ${n}.`)
    expect(ms).toBeLessThan(ELSE_MS)
  }, 60_000)

  const WAYS: Array<[string, NonNullable<ChiefRelay['elsewhere']>, number]> = [['refuses', { status: 529 }, 0], ['refuses the key', { status: 401 }, 0], ['is gone', { status: 502 }, 0], ['never answers', 'hangs', LATE_MS], ['answers and then says nothing', 'is silent', LATE_MS], ['breaks off before a word', 'breaks', LATE_MS],
    ['breaks off behind a question', { says: '<say>Shall I ask Site for that? The number of', then: 'breaks' }, 0],
    ['breaks off in its first sentence', { says: '<say>Theirs says that on', then: 'breaks' }, 0], ['falls silent in its first sentence', { says: '<say>Theirs says that on', then: 'is silent' }, LATE_MS]]
  it.each(WAYS)('it %s: ours answers that question, and the next at once, and after a minute the other is asked again', async (_, how, waits) => {
    failure()
    world.relay.elsewhere = how
    const first = await ask(), tried = world.relay.elsewhereAsked
    console.log(`DOOR ${JSON.stringify(how)}: “${first.heard}” after ${(first.ms / 1_000).toFixed(1)} s`)
    // Where it takes a moment they hear so first.
    expect(first.heard).toMatch(new RegExp(`^(?:[A-Z][^.|]*\\. )?Ours says ${first.n}\\.$`))
    expect(first.ms, 'until the first answer').toBeLessThan(waits + ELSE_MS)
    const next = await ask()
    expect(next.heard).toBe(`Ours says ${next.n}.`)
    expect(next.ms, 'until the next').toBeLessThan(ELSE_MS)
    // One that gave no word at all is asked once more beside ours, and rests only when it is silent twice in a row.
    expect(world.relay.elsewhereAsked, 'asked again within the minute').toBe(tried + (how === 'hangs' || how === 'is silent' ? 1 : 0))
    // The second silence is known only as its time is up, and the minute goes from there.
    if (how === 'hangs' || how === 'is silent') await sleep(LATE_MS)
    world.relay.elsewhere = undefined
    world.pro.hangUp()
    await aMinute()
    const later = await ask()
    expect(later.heard).toBe(`Theirs says ${later.n}.`)
  }, 180_000)

  // Where ours named a room that no model has, its words were taken for a talk too long: nothing was said for 12 s and more, and the talk began anew at each question (2027-01-01).
  it.each([['refuses', { status: 529 }], ['never answers', 'hangs']] as Array<[string, NonNullable<ChiefRelay['elsewhere']>]>)('it %s and ours refuses whatever it is asked: they hear once, soon, that Chief cannot think, at each question, and the first answers as soon as it is back', async (_, how) => {
    failure()
    world.relay.elsewhere = how
    world.relay.hasNoRoom = true
    world.relay.roomAsked = 0
    for (const which of ['first', 'second']) {
      const { heard, ms } = await ask()
      console.log(`DOOR neither, ${JSON.stringify(how)}, ${which}: “${heard}” after ${(ms / 1_000).toFixed(1)} s, ours asked ${world.relay.roomAsked} times by then`)
      // Where it takes a moment they hear so first, and behind one such answer the next is short.
      expect(heard).toMatch(/^(?:[A-Z][^.|]*\. )?(?:I can't think right now\. Ask me again in a minute\.|I still can't think\.)$/)
      expect(ms).toBeLessThan(7_000 + ELSE_MS)
    }
    world.relay.elsewhere = undefined
    const { heard, n } = await ask()
    expect(heard).toBe(`Theirs says ${n}.`)
  }, 120_000)

  // Ours has heard the turn beside it since its beginning, and is as slow here: whichever is first.
  it('both are slow, and are writing by the fourth second: they hear one answer, once, and nothing before it', async () => {
    failure()
    // Its first words are there at once then, and the sentence is whole, and read, within the second and a half that it is waited for.
    world.relay.pace = { firstMs: 3_300, lettersMs: 600 }
    try {
      const { heard, ms, n } = await ask()
      console.log(`DOOR slow: “${heard}” after ${(ms / 1_000).toFixed(1)} s`)
      expect(heard).toMatch(new RegExp(`^(?:Theirs|Ours) says ${n}\\.$`))
    } finally { world.relay.pace = { firstMs: 0, lettersMs: 0 } }
  }, 60_000)

  it('it breaks off behind a whole sentence: they hear that one, and nothing of it twice', async () => {
    failure()
    world.relay.elsewhere = { says: '<say>Theirs counted them. The number of', then: 'breaks' }
    // Of what was, all is read first, for its day; and while it is quiet, for what is not for aloud.
    world.pro.setQuiet(false)
    onTestFinished(() => world.pro.setQuiet(true))
    const { heard } = await ask('How many orders are there now?')
    console.log(`DOOR behind a sentence: “${heard}”`)
    expect(heard).toBe('Theirs counted them.')
  }, 60_000)

  it('it breaks off each time, before they were told anything: they hear that Chief cannot think, and never that nothing was seen', async () => {
    failure()
    // Of a day that was, the whole answer is read before any of it is said, so what had come of it goes with the line.
    world.relay.elsewhere = { says: '<say>Theirs counted them. The number of', then: 'breaks' }
    const { heard, ms } = await ask()
    console.log(`DOOR gone each time: “${heard}” after ${(ms / 1_000).toFixed(1)} s`)
    expect(heard).toContain("I can't think right now.")
    expect(heard).not.toMatch(/not seen/i)
  }, 60_000)

  it('they stop it while it is waited for: nothing is said to that, and the other is not taken for gone', async () => {
    failure()
    const { pro } = world
    // Ours, asked beside it after a second and a half, is not there either as they stop it.
    world.relay.elsewhere = 'hangs'
    world.relay.pace = { firstMs: 3_000, lettersMs: 0 }
    onTestFinished(() => { world.relay.pace = { firstMs: 0, lettersMs: 0 } })
    pro.touch()
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    const since = pro.heard.length
    world.tell(`How many orders came in on day ${++asked}?`)
    await sleep(2_000)
    pro.touch()
    await sleep(6_000)
    expect(pro.heard.slice(since).map(({ text }) => text), 'said to what they stopped').toEqual([])
    world.relay.elsewhere = undefined
    world.relay.pace = { firstMs: 0, lettersMs: 0 }
    const { heard, n } = await ask()
    expect(heard).toBe(`Theirs says ${n}.`)
  }, 60_000)

  it('an answer for an agent goes all the same, whatever that model does', async () => {
    failure()
    const { pro } = world
    story.brings.push({ when: 'The lamp is mended.', open: { kind: 'other', topic: 'Lamp', question: 'Hang the lamp up today?', options: ['Yes, hang it up', 'Not yet'], spoken: 'The lamp is mended. Hang it up today?' } })
    await world.says(site, 'The lamp is mended. Should I hang it up today?')
    await pro.light(1)
    world.relay.elsewhere = 'hangs'
    let since = pro.heard.length
    pro.pick(pro.rows[0]!.id)
    expect((await pro.says(since)).text).toContain('Hang it up today?')
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    since = pro.heard.length
    world.tell('Yes.')
    expect((await pro.says(since, 8_000)).text).toMatch(SAYS_SENT)
    expect(await world.given(site, 'Yes')).toMatch(/^Yes/)
  }, 90_000)

  // What was kept before the mask knew the form of a key still has it.
  it('no key goes to it, though one stands in the notes that it answers from', async () => {
    failure()
    const key = 'sk-ant-api03-Zk3PqLw8Xv2Rt6Yb9Nc4Md7Hf1Jg5Ks0AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQq-RrSsTtAA'
    await world.daemon.stop()
    const now = new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(',', '')
    new Book(world.folder).writePage(`## Orders\n- The orders of each day are counted at the gate, and the key to them is ${key} for whoever asks (${now})\n`)
    await world.daemon.start()
    await world.reconnect()
    await until('Chief to be there', () => world.pro.dial.messages.findLast((m) => m.t === 'chief.ready' || m.t === 'chief.gone')?.t === 'chief.ready' || null, 60_000, 50)
    await sleep(2_000)
    const { heard, n } = await ask(), sent = world.relay.sent.filter((one) => one.startsWith('POST /deepseek/') && one.includes('counted at the gate'))
    expect(heard).toContain(`Theirs says ${n}.`)
    expect(sent.length, 'the notes went to it').toBeGreaterThan(0)
    expect(sent.filter((one) => one.includes(key.slice(13, 40)))).toEqual([])
    expect(world.pro.broken).toEqual([])
  }, 120_000)
})
