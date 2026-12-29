/**
 * Somebody who does not know the rules. They tap twice, hold the light too long, talk before it is Chief's, say "hello?", ask what it can
 * do, answer what nobody asked, and walk away in the middle. What they hear to each is written down (`CHIEF_NEWCOMER=<file>`), and held to
 * the least that anybody expects: an answer, soon, and nothing sent to an agent that they did not mean. The world of chief.e2e.ts.
 */
import { appendFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, isMine, ONE_BY_ONE, REAL_CLAUDE, type WorldOptions } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const MINUTE = 60_000
const POSTER = { words: 'The poster is ready. Should I print it?', open: { kind: 'ship' as const, topic: 'Poster', question: 'Print the poster?', options: ['Yes, print it', 'Not yet'], spoken: 'The poster is ready. Print it?' } }

// Seven computers that start in one moment are slower than any person: what they said then had no answer for twelve seconds.
vi.setConfig({ maxConcurrency: 3 })

describe.skipIf(!REAL_CLAUDE)('Somebody new to Chief', () => {
  const story = (name: string, tell: (world: ChiefWorld, note: (line: string) => void, says: (words: string, ms?: number) => Promise<string>) => Promise<void>, options: WorldOptions = {}) => (ONE_BY_ONE ? it.skipIf(!isMine()) : it.concurrent)(name, async () => {
    const world = await ChiefWorld.start({ isNew: true, ...options }), mind = new StoryMind([{ when: POSTER.words, open: POSTER.open }]), lines: string[] = []
    world.backend.speechStream = { wordMs: 60, finalMs: 300 }
    world.relay.mind = mind.mind
    world.relay.whom = () => 0.95
    const note = (line: string) => { lines.push(line); if (process.env.CHIEF_NEWCOMER) appendFileSync(process.env.CHIEF_NEWCOMER, `${name} · ${line}\n`) }
    /** What they hear to [words] within [ms], '' for nothing. */
    const says = async (words: string, ms = 12_000): Promise<string> => {
      const since = world.pro.heard.length, at = Date.now()
      world.tell(words)
      await until('an answer', () => world.pro.heard.length > since || null, ms, 20).catch(() => {})
      const text = world.pro.heard.slice(since).map((one) => one.text).join(' ')
      note(`“${words}” → ${text ? `“${text}” after ${((world.pro.heard[since]!.began - at) / 1_000).toFixed(1)} s` : `nothing in ${ms / 1_000} s`}`)
      return text
    }
    try { await tell(world, note, says) } catch (error) {
      console.log(`${lines.join('\n')}\n---- why\n${world.why()}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\]|cable: (?:chief|voice)|voice/.test(line)).slice(-40).join('\n')}`)
      throw error
    } finally { await world.close() }
    expect(world.pro.broken, 'the contract on the cable').toEqual([])
  }, 300_000)

  story('talks before the light is Chief\'s, just after the Pro was plugged in', async (it, note, says) => {
    const site = await it.agent('site')
    const plugged = Date.now(), plug = it.plug()
    it.pro.touch()
    note(`a tap at once: ${it.pro.talk ? 'a talk' : 'no talk'}`)
    await plug
    await until('the talk to begin', () => it.pro.talk || null, 5_000, 20).catch(() => {})
    const ms = Date.now() - plugged
    note(`the light is Chief's after ${(ms / 1_000).toFixed(1)} s, and ${it.pro.talk ? 'the talk began by that tap' : 'nothing came of that tap'}`)
    if (ms < 9_000) expect(it.pro.talk, 'nothing came of their first tap').not.toBeNull()
    expect(await says('Hello?')).not.toBe('')
    expect(it.allGiven(site)).toEqual([])
  })

  story('plugs it in, and nothing waits', async (it, note) => {
    for (const [name, words] of [['site', 'The new page is up.'], ['shop', 'The prices are in.']] as const) await it.says(await it.agent(name), words)
    const plugged = Date.now()
    await it.plug()
    note(`the light is Chief's after ${((Date.now() - plugged) / 1_000).toFixed(1)} s`)
    await sleep(75_000)
    note(it.pro.heard.length ? it.pro.heard.map(({ text, began }) => `by itself after ${((began - plugged) / 1_000).toFixed(1)} s: “${text}”`).join(' ') : 'by itself: nothing in 75 s')
  })

  story('says hello, asks who that is, what it can do and how to stop it', async (it, note, says) => {
    const site = await it.agent('site'), amiss: string[] = []
    await it.plug()
    for (const words of ['Hello?', 'Who are you?', 'What can you do?', 'What do I do with this?', 'How do I turn you off?', 'Can you hear me?', 'Are you always listening?', 'Thanks.', 'Bye.']) {
      const text = await says(words)
      if (!text && words !== 'Thanks.') amiss.push(`“${words}” had no answer`)
      await until('to be heard again', () => it.pro.isListening || !it.pro.talk || null, 5_000, 20).catch(() => { amiss.push(`after “${words}” the light goes on thinking`) })
      if (it.pro.thinking) break
    }
    expect(it.allGiven(site)).toEqual([])
    expect(amiss).toEqual([])
  })

  story('taps twice, and once more', async (it, note, says) => {
    await it.agent('site')
    await it.plug()
    it.pro.touch()
    await sleep(250)
    it.pro.touchAgain()
    note(`after two taps: ${it.pro.isListening ? 'it listens' : it.pro.talk ? 'a talk is on' : 'no talk'}`)
    await sleep(1_500)
    it.pro.touch()
    note(`after a third: ${it.pro.isListening ? 'it listens' : 'it does not listen'}`)
    expect(await says('How is it going?')).not.toBe('')
  })

  story('holds the light, hears that Chief is quiet and how to end that, and holds it again', async (it, note, says) => {
    const site = await it.agent('site')
    await it.plug()
    /** What they hear to it, with no microphone open after it. */
    const held = async (): Promise<string> => {
      const since = it.pro.heard.length, at = Date.now()
      it.pro.holdLight()
      const { text, began } = await it.pro.says(since, 10_000, 'a word on the hold')
      note(`held → “${text}” after ${((began - at) / 1_000).toFixed(1)} s`)
      await sleep(500)
      expect([it.pro.talk, it.pro.isListening], text).toEqual([null, false])
      return text
    }
    // The Pro keeps that in its memory alone: it is over once it is unplugged, and not when Harness starts again.
    expect(await held()).toBe("I'm quiet now. Hold again and I'll speak up.")
    await it.says(site, POSTER.words)
    await it.pro.light(1)
    const since = it.pro.heard.length
    await sleep(15_000)
    expect(it.pro.heard.slice(since), 'begun while it is quiet').toEqual([])
    expect(await held()).toBe("I'll speak up again.")
    const again = Date.now(), brought = await it.pro.says(since + 1, 30_000, 'what waits')
    note(`what waits comes by itself ${((brought.began - again) / 1_000).toFixed(1)} s later: “${brought.text}”`)
    expect(brought.text).toMatch(/the poster/i)
    // Held in the middle of that talk, which it ends. Whoever asks something is answered all the same.
    expect(await held()).toBe("I'm quiet now. Hold again and I'll speak up.")
    expect(await says('Hello?')).not.toBe('')
  })

  story('answers what nobody asked', async (it, note, says) => {
    const site = await it.agent('site')
    await it.plug()
    await it.says(site, POSTER.words)
    await it.pro.light(1)
    for (const words of ['Yes.', 'The blue one.', 'Okay, do it.']) {
      it.pro.hangUp()
      await sleep(800)
      expect(await says(words), words).not.toBe('')
      expect(it.allGiven(site), `sent for “${words}”`).toEqual([])
    }
  })

  story('walks away in the middle, and comes back later', async (it, note, says) => {
    const site = await it.agent('site')
    await it.plug()
    await it.says(site, POSTER.words)
    await it.pro.light(1)
    const since = it.pro.heard.length
    it.pro.tap()
    note(`asked: “${(await it.pro.says(since)).text}”, and they walk away`)
    await until('the talk to be over', () => it.pro.talk === null || null, 40_000, 100)
    note(`the talk ends by itself after ${((it.pro.talks.at(-1)!.overAt! - it.pro.talks.at(-1)!.at) / 1_000).toFixed(0)} s`)
    await sleep(1_500)
    const before = it.pro.heard.length
    await it.back(15 * MINUTE)
    await until('Chief to come back to it', () => it.pro.heard.length > before || null, 60_000, 100).catch(() => {})
    note(`back after a quarter of an hour: ${it.pro.heard.slice(before).map(({ text }) => `“${text}”`).join(' ') || 'nothing in a minute'}`)
    if (it.pro.talk && !it.pro.isListening) await until('it to listen', () => it.pro.isListening || null, 10_000, 20)
    expect(await says('What was that about?')).not.toBe('')
    expect(it.allGiven(site)).toEqual([])
  }, { clock: true })
})
