/**
 * LIVE as voice notes with both ends real: the Pro's firmware, built for this computer (devices/harness-pro/firmware/test/pro_sim.c), against the whole daemon, its devices and Chief's
 * process (harness/realPro.ts). A finger on the keys of the glass, a voice at a person's pace, the room around it: what is said here is on the clock, as it is for them. The rules of
 * it, case by case, are chiefLive.e2e.ts's. `PRO_SIM` is that program (pro_sim.sh); without it nothing here runs.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { RealPro, type Clip } from './harness/realPro.js'
import { isTheirs, ROOMS } from './harness/room.js'

const QUIET_MS = 20_000

describe.skipIf(!REAL_CLAUDE || !process.env.PRO_SIM)('LIVE as voice notes on a Pro with its real firmware', () => {
  let world: ChiefWorld, pro: RealPro, harbor: string, docs: string, mill: string
  const failure = (): void => { onTestFailed(() => { console.log(`---- the Pro\n${pro.log.slice(-70).join('\n')}\n---- why\n${world.why(20)}`) }) }
  const keysAt = (): string[] => pro.screen.hits.filter(({ action }) => action === 'follow').sort((a, b) => a.y - b.y || a.x - b.x).map(({ id }) => id)
  const isAtRest = (): boolean => !pro.screen.mic && !pro.screen.line && pro.screen.light !== 'speaks'
  const isRecording = (agent: string): boolean => pro.screen.mic && pro.screen.line === agent
  const goes = async (page: 'live' | 'chief'): Promise<void> => {
    if ((pro.screen.page === 'live') !== (page === 'live')) pro.swipe(page === 'live' ? 'left' : 'right')
    await until(page, () => (pro.screen.page === 'live') === (page === 'live') || null, 6_000, 20)
    await sleep(700)
  }
  /** A press, no sooner than anybody makes it on purpose: the keys may just have taken their places. */
  const presses = async (agent: string): Promise<void> => { await sleep(500); pro.tapOn('follow', agent) }
  const records = async (agent: string): Promise<void> => {
    if (pro.screen.news.includes(agent)) await hears(agent)
    await presses(agent)
    await until('its key to record', () => isRecording(agent) || null, 3_000, 5)
    await sleep(250)
  }
  /** One note, its parts so far from each other, sent by a second press: the agent has just that, once. */
  const notes = async (agent: string, words: string, stops: readonly number[] = []): Promise<number> => {
    const had = world.allGiven(agent).length
    await records(agent)
    for (const [i] of words.split(' … ').entries()) { if (i) await sleep(stops[i - 1]!); await pro.says(words, i) }
    expect([isRecording(agent), world.allGiven(agent).length], 'over, or sent, before they pressed').toEqual([true, had])
    const at = Date.now()
    await presses(agent)
    await until('the microphone to be shut', () => !pro.screen.mic || null, 2_000, 2)
    await until(`it to have “${words}”`, () => world.allGiven(agent).length > had || null, 30_000, 10)
    const ms = Date.now() - at
    expect(world.allGiven(agent).slice(had)).toEqual([words.replaceAll(' … ', ' ')])
    return ms
  }
  const green = async (...agents: string[]): Promise<void> => { await until('to be green', () => agents.every((one) => pro.screen.news.includes(one)) || null, 45_000, 20); await sleep(400) }
  /** They press its green key and hear it out: then it is black and at rest. */
  const hears = async (agent: string): Promise<Clip> => {
    const n = pro.heard.length
    await presses(agent)
    const clip = await until('it to have said it', () => pro.heard[n] ?? null, 40_000, 10)
    await until('its key to be black and at rest', () => (isAtRest() && !pro.screen.news.includes(agent)) || null, 4_000, 10)
    return clip
  }
  const clears = async (): Promise<void> => { for (let still = 0; still < 4; still++) { for (const one of [...pro.screen.news]) { still = 0; await hears(one) } await sleep(400) } }

  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = new StoryMind().mind
    // A note that nobody ended is read once (brain/line/whose.ts), as a good reader does.
    world.relay.whom = (heard) => (isTheirs(heard) ? 0.97 : 0.03)
    pro = await RealPro.open(world)
    ;[harbor, docs, mill] = await Promise.all(['harbor', 'docs', 'mill'].map((name) => world.agent(name))) as [string, string, string]
    await pro.plug()
    await until('the light', () => pro.screen.page === 'chief' || null, 60_000, 50)
    await sleep(1_500)
    pro.swipe('left')
    await until('three keys', () => (pro.screen.page === 'live' && keysAt().length === 3) || null, 20_000, 50)
    // How loud they are is known from a note of theirs.
    await notes(harbor, 'Is the map there?')
  }, 200_000)
  afterAll(async () => { await pro?.close(); await world?.close() })
  beforeEach(async () => { pro.sounds(ROOMS.silence); await goes('live'); await until('nothing to be on', () => isAtRest() || null, 40_000, 20); await clears() }, 90_000)

  it('a note with pauses of 3, 8 and 15 seconds goes by the second press, whole and once: no voice and no microphone behind it, its answer is green, a press plays that, and the next one records', async () => {
    failure()
    const ms = await notes(mill, 'Move the crane to the … um, left. … And paint the … boat blue.', [3_000, 8_000, 15_000])
    console.log(`it had it ${ms} ms after the press`)
    const n = pro.heard.length
    await green(mill)
    await sleep(3_000)
    expect([pro.heard.length, isAtRest()], 'said by itself, or a microphone').toEqual([n, true])
    expect((await hears(mill)).text).toMatch(/crane/)
    await sleep(2_000)
    expect(isAtRest()).toBe(true)
    await notes(mill, 'Thank you.')
  }, 150_000)

  it('they talk for a minute and a half, with a breath here and there: all of it is one note', async () => {
    failure()
    const words = Array.from({ length: 14 }, (_, i) => `Boat ${i + 1} is at pier ${i + 2}, and it needs paint.`).join(' … ')
    await notes(docs, words, Array.from({ length: 13 }, (_, i) => 800 + (i % 4) * 900))
  }, 240_000)

  it.each([['silence', 'silence'], ['a colleague farther off', 'colleague'], ['music', 'music'], ['three voices far off', 'crowd']] as const)('twenty seconds behind their last word it goes by itself, and with none of theirs nothing goes: in %s', async (_, room) => {
    failure()
    pro.sounds(ROOMS[room])
    await sleep(1_000)
    for (const hasTheirs of [true, false]) {
      const had = world.allGiven(docs).length
      await records(docs)
      if (hasTheirs) await pro.says('Count the pages, please.')
      const at = Date.now()
      await until('it to be over', () => isAtRest() || null, 45_000, 20)
      const ms = Date.now() - at
      await sleep(4_000)
      const got = world.allGiven(docs).slice(had)
      console.log(`${room}, ${hasTheirs ? 'behind their words' : 'nobody speaks into it'}: over after ${(ms / 1_000).toFixed(1)} s, it has ${JSON.stringify(got)}`)
      expect(Math.abs(ms - QUIET_MS), 'not after twenty seconds').toBeLessThan(2_500)
      // It ends with their last word: twenty seconds of the room are no part of it. A word that was being said right then may be.
      if (hasTheirs) expect(got).toEqual([expect.stringMatching(/Count the pages, please\.(?:\s\S+)?$/)])
      else expect(got).toEqual([])
      if (hasTheirs) { await green(docs); await hears(docs) }
    }
  }, 180_000)

  it('a finger that rests for three seconds is a press and nothing else: it records, and sends', async () => {
    failure()
    const had = world.allGiven(mill).length
    await sleep(500)
    pro.tapOn('follow', mill, 3_000)
    await until('its key to record', () => isRecording(mill) || null, 6_000, 5)
    await pro.says('Oil the wheel.')
    pro.tapOn('follow', mill, 3_000)
    await until('it to have that', () => world.allGiven(mill).length > had || null, 25_000, 10)
    expect([world.allGiven(mill).slice(had), pro.screen.mic]).toEqual([['Oil the wheel.'], false])
  }, 90_000)

  it('another key in the middle of a note: that goes, and the other records, or plays where it is green; a press on the one that plays stops it, and it is heard', async () => {
    failure()
    await notes(harbor, 'How many boats are in?')
    await green(harbor)
    const [a, b] = [world.allGiven(docs).length, world.allGiven(mill).length]
    await records(docs)
    await pro.says('Read the second chapter again.')
    await presses(mill)
    await until('the other to record', () => isRecording(mill) || null, 3_000, 5)
    await sleep(250)
    await pro.says('Stop the wheel.')
    await presses(harbor)
    await until('the green one to play', () => (pro.screen.light === 'speaks' && pro.screen.line === harbor) || null, 15_000, 5)
    await sleep(700)
    await presses(harbor)
    await until('all to be at rest', () => isAtRest() || null, 3_000, 5)
    await until('both to have theirs', () => (world.allGiven(docs).length > a && world.allGiven(mill).length > b) || null, 20_000, 10)
    await sleep(2_500)
    expect([world.allGiven(docs).slice(a), world.allGiven(mill).slice(b), pro.screen.news.includes(harbor), isAtRest()]).toEqual([['Read the second chapter again.'], ['Stop the wheel.'], false, true])
  }, 120_000)

  it('they swipe away with words on their lips: those go, nothing sounds, and the light is Chief\'s', async () => {
    failure()
    const had = world.allGiven(mill).length, n = pro.heard.length
    await records(mill)
    await pro.says('Lower the flag.')
    pro.swipe('right')
    await until('it to have that', () => world.allGiven(mill).length > had || null, 20_000, 10)
    await sleep(3_000)
    expect([world.allGiven(mill).slice(had), pro.heard.length, pro.screen.mic, pro.screen.page]).toEqual([['Lower the flag.'], n, false, 'chief'])
  }, 60_000)

  it('the cable is out in the middle of a note: what was made out goes, once, with its end marked as missing, no key is at anything as it is back, and the next note works', async () => {
    failure()
    const had = world.allGiven(mill).length
    await records(mill)
    await pro.says('Break the')
    await pro.unplug()
    await sleep(1_500)
    await pro.plug()
    await until('the glass to be there again', () => (pro.screen.page !== '' && pro.screen.hits.length > 0) || null, 60_000, 50)
    await sleep(3_000)
    await goes('live')
    await until('the keys', () => keysAt().length >= 3 || null, 30_000, 50)
    expect([world.allGiven(mill).slice(had), isAtRest()]).toEqual([['Break the…'], true])
    await notes(mill, 'Oil the wheel.')
  }, 150_000)

  it('the keys take their places: whom they had a note for is first, at once as it is over, the green ones before all; and none moves while one records', async () => {
    failure()
    const five = await Promise.all(['ash', 'birch', 'cedar', 'elm', 'fir'].map((name) => world.agent(name)))
    for (const one of five) { await world.says(one, 'Good morning.'); await sleep(1_100) }
    await until('all keys', () => keysAt().length >= 6 || null, 30_000, 50)
    await sleep(1_000)
    const low = keysAt().at(-1)!, before = keysAt()
    await records(low)
    // A key turns green meanwhile, and stays where it is.
    const end = await world.works(five[0]!)
    await pro.says('Mind the roots.')
    expect(keysAt(), 'the keys moved while one records').toEqual(before)
    const at = Date.now()
    await presses(low)
    await until('it to stand first', () => keysAt()[pro.screen.news.length] === low || keysAt()[0] === low || null, 6_000, 5)
    console.log(`first ${Date.now() - at} ms after the press`)
    await end('The bark is counted.')
    await green(low)
    await until('the green one to stand before all', () => keysAt().slice(0, pro.screen.news.length).every((id) => pro.screen.news.includes(id)) || null, 6_000, 20)
  }, 240_000)
})
