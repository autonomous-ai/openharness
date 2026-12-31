/**
 * LIVE as a desk phone for agents (devices/harness-pro/docs/live-talk.md) on a Pro with its real firmware (harness/realPro.ts): a finger on a tile, a voice into the
 * microphone, and behind it the real daemon, devices and Chief's process. The rules one by one are in chiefLive.e2e.ts, with a Pro that is played by them. This is
 * whether the two real ones hold them together, word for word, and how long each step takes. Everybody and everything here is made up.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { RealPro, type Clip } from './harness/realPro.js'

/** As one reads it: a mark at its end, and nothing that hangs in the air. */
const reads = (words: string): number => (/[.!?]$/.test(words.trim()) && !/\b(?:and|or|to|the|that|then|uhm)[.,]?$/i.test(words.trim()) ? 1 : 0.03)
const LINE_MS = 20_000

describe.skipIf(!REAL_CLAUDE || !process.env.PRO_SIM)('LIVE on a Pro with its real firmware', () => {
  let world: ChiefWorld, pro: RealPro, harbor: string, docs: string, mill: string
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = new StoryMind().mind
    pro = await RealPro.open(world)
    ;[harbor, docs, mill] = await Promise.all(['harbor', 'docs', 'mill'].map((name) => world.agent(name))) as [string, string, string]
    await pro.plug()
    await until('the light', () => pro.screen.page === 'chief' || null, 60_000, 50)
    await sleep(1_500)
    pro.swipe('left')
    await until('three tiles', () => (pro.screen.page === 'live' && pro.screen.hits.filter(({ action }) => action === 'follow').length === 3) || null, 20_000, 50)
  }, 200_000)
  afterAll(async () => { await pro?.close(); await world?.close() })
  beforeEach(async () => {
    world.relay.whom = (heard) => (/lunch|that door|train to/i.test(heard) ? 0.03 : 0.97)
    world.relay.throughs = reads
    await rests()
  }, 60_000)
  const failure = (): void => { onTestFailed(() => { console.log(`---- the Pro\n${pro.log.slice(-80).join('\n')}\n---- why\n${world.why(24)}\n---- pauses\n${world.log.split('\n').filter((line) => /paused ·|voice turn|recording ended/.test(line)).slice(-14).join('\n')}`) }) }

  const press = (agent: string): void => pro.tapOn('follow', agent)
  const isOn = (agent: string): boolean => pro.screen.mic && pro.screen.line === agent
  /** They are on its line: a press where they are not. A green one says first what is new. How long it took from that press on. */
  const picksUp = async (agent: string): Promise<number> => {
    const from = Date.now()
    // On its line already, and it speaks: a press would hang up.
    if (!isOn(agent) && pro.screen.line !== agent) press(agent)
    await until('its microphone to be open on that line', () => isOn(agent) || null, 30_000, 5)
    return Date.now() - from
  }
  /** They say it, and stop: [agent] has just that. How long that took from their last word on. */
  const says = async (agent: string, words: string): Promise<number> => {
    const had = world.allGiven(agent).length
    await picksUp(agent)
    await pro.says(words)
    const from = Date.now()
    await until(`it to have “${words}”`, () => world.allGiven(agent).length > had || null, 20_000, 5)
    expect(world.allGiven(agent).slice(had)).toEqual([words])
    return Date.now() - from
  }
  /** What the agent of the open line says by itself: the clip [n]. Then it listens again. */
  const hears = async (agent: string, n: number): Promise<Clip> => {
    await until('it to speak', () => pro.screen.light === 'speaks' || pro.heard.length > n || null, 40_000, 5)
    expect(pro.screen.line, 'said on the line of another').toBe(agent)
    // What it tells while it works on it comes first, and its answer behind that.
    return await until('it to have said that', () => pro.heard.slice(n).find(({ text }) => !/^considering: /.test(text)) ?? null, 30_000, 5)
  }
  const presses = async (agent: string): Promise<Clip> => {
    const n = pro.heard.length
    press(agent)
    return await hears(agent, n)
  }
  /** They leave it alone until nothing is on. */
  const rests = async (): Promise<void> => { await until('the line to be over', () => (!pro.screen.talk && !pro.screen.mic && pro.screen.light !== 'speaks') || null, 60_000, 20); await sleep(600) }
  /** Off the line, by its tile: with nothing said it is only over. */
  const hangsUp = async (agent: string): Promise<void> => {
    for (let presses = 0; presses < 5 && pro.screen.line === agent; presses++) { await sleep(800); if (pro.screen.line === agent) press(agent); await sleep(300) }
    await rests()
  }
  /** What the glass said since [from] of the light. */
  const glass = (from: number): string[] => pro.log.slice(from).filter((line) => line.includes('glass: ')).map((line) => line.split('glass: ')[1]!)

  it('back and forth with one agent and one press: it answers by itself, listens at once, never thinks, and left alone it is over after twenty seconds', async () => {
    failure()
    const from = pro.log.length, voices = world.relay.voiced.length
    const opened = await picksUp(harbor)
    for (const [i, words] of ['How far are you with the map?', 'Then do the harbor first.', 'Good, and call me when it is done.'].entries()) {
      if (i) await sleep(7_000)
      const n = pro.heard.length, ms = await says(harbor, words), had = Date.now(), { text, ok, began, ended } = await hears(harbor, n)
      await until('its microphone to be open again', () => isOn(harbor) || null, 3_000, 2)
      console.log(`“${words}” · the agent has it ${ms} ms after the last word · “${text}” begins ${began - had} ms after that · it listens ${Date.now() - ended} ms after its last word`)
      expect(ok, 'heard to its end').toBe(true)
      expect(text).toContain(words.replace(/[.?]$/, ''))
    }
    console.log(`the microphone is open ${opened} ms after the press`)
    expect(new Set(world.relay.voiced.slice(voices).map(({ voice }) => voice)).size, 'one voice for one agent').toBe(1)
    const at = Date.now(), n = pro.heard.length
    await until('the line to be over', () => !pro.screen.talk || null, 40_000, 20)
    console.log(`left alone it was over after ${Date.now() - at} ms`)
    expect(Math.abs(Date.now() - at - LINE_MS)).toBeLessThan(2_000)
    await sleep(3_000)
    expect([pro.screen.mic, pro.heard.length, pro.screen.news.includes(harbor)]).toEqual([false, n, false])
    expect(glass(from).filter((one) => /\bthinks\b/.test(one)), 'a light that thinks on a line').toEqual([])
    expect([...world.allGiven(docs), ...world.allGiven(mill)]).toEqual([])
  }, 180_000)

  // A fixed length of silence had cut people off in the middle of a sentence.
  it.each([
    ['two seconds between its sentences', 'Move the crane to the left. … Paint the boat blue. … Put the lamp on the pier. … And close the gate.', [2_000, 2_000, 2_000]],
    ['five seconds behind half a sentence', 'Put the lighthouse on the … north side, and paint it white.', [5_000]],
    ['a word that they look for', 'Take the small one and … uhm … the green one.', [3_500, 4_500]],
  ] as const)('what they say with %s is one message, and whole', async (_, all, stops) => {
    failure()
    const had = world.allGiven(mill).length
    await picksUp(mill)
    for (const [i] of all.split(' … ').entries()) {
      if (i) await sleep(stops[i - 1]!)
      expect([isOn(mill), world.allGiven(mill).length], 'cut off, or sent, before they were done').toEqual([true, had])
      await pro.says(all, i)
    }
    await until('it to have that', () => world.allGiven(mill).length > had || null, 20_000, 10)
    await sleep(1_500)
    expect(world.allGiven(mill).slice(had)).toEqual([all.replaceAll(' … ', ' ')])
    await hangsUp(mill)
  }, 120_000)

  it('they talk for a minute and a half, with a breath here and there: nothing ends it but that they are through, and all of it goes', async () => {
    failure()
    const had = world.allGiven(docs).length, parts = Array.from({ length: 24 }, (_, i) => `Shelf ${i + 1} goes up.`), all = parts.join(' … ')
    await picksUp(docs)
    const from = Date.now()
    for (const [i] of parts.entries()) {
      await pro.says(all, i)
      expect([isOn(docs), world.allGiven(docs).length], `cut off after ${Math.round((Date.now() - from) / 1_000)} s`).toEqual([true, had])
      if (i < parts.length - 1) await sleep(i % 3 ? 800 : 1_900)
    }
    console.log(`they talked for ${Math.round((Date.now() - from) / 1_000)} s`)
    await until('it to have that', () => world.allGiven(docs).length > had || null, 20_000, 10)
    await sleep(1_500)
    expect(world.allGiven(docs).slice(had)).toEqual([parts.join(' ')])
    await hangsUp(docs)
  }, 260_000)

  // What was cut too early is not lost, whatever the moment in which they go on: before, as and after one recording gives way to the next.
  it('they go on in the very moment in which it took them to be through: no word is missing, none is there twice, and all are in their order', async () => {
    failure()
    // At work it takes what they say, and says nothing into it.
    const end = await world.works(mill), counts: number[] = []
    for (const [i, ms] of [2_200, 2_400, 2_500, 2_600, 2_700, 2_800, 2_900, 3_100].entries()) {
      const had = world.allGiven(mill).length, first = `Boat ${i + 1} is red.`, second = `Number ${i + 1} gets a flag.`
      await picksUp(mill)
      await pro.says(first)
      await sleep(ms)
      await pro.says(second)
      await sleep(6_000)
      counts.push(world.allGiven(mill).length - had)
      if (i === 7) await end('All the boats are done.')
    }
    await until('it to have all of it', () => world.allGiven(mill).join(' ').includes('Number 8 gets a flag.') || null, 90_000, 100)
    await sleep(2_000)
    console.log(`in messages: ${counts.join(', ')}`)
    const words = (all: string[]): string => all.filter((one) => /Boat|Number|flag|red/.test(one)).join(' ')
    expect(words(world.allGiven(mill))).toBe([1, 2, 3, 4, 5, 6, 7, 8].map((i) => `Boat ${i} is red. Number ${i} gets a flag.`).join(' '))
    await rests()
  }, 300_000)

  it('a word more is made out once their question has gone: the agent has the question once, and their next one goes as well', async () => {
    failure()
    const had = world.allGiven(docs).length
    await picksUp(docs)
    for (const [i, question] of ['How many boats came in this morning?', 'And how many went out again?'].entries()) {
      world.backend.lastWord = i ? null : 'Would'
      await pro.says(question)
      await until('it to have that', () => world.allGiven(docs).slice(had).join(' ').includes(question) || null, 20_000, 10)
      await sleep(4_000)
      if (!i) expect(world.backend.lastWord, 'the word came').toBeNull()
      await until('its microphone to be open', () => isOn(docs) || null, 30_000, 10)
    }
    const given = world.allGiven(docs).slice(had)
    console.log(`it has: ${given.join(' | ')}`)
    expect(given.filter((one) => one !== 'Would')).toEqual(['How many boats came in this morning?', 'And how many went out again?'])
    await rests()
  }, 180_000)

  it('a finger that rests for three seconds is a press and nothing else: it picks up, and hangs up, on the light as on a key', async () => {
    failure()
    const quiet = (): string[] => world.files().filter(({ path }) => /quiet\.jsonl$/.test(path)).map(({ text }) => text), before = quiet(), heard = pro.heard.length, sent = world.allGiven(mill).length
    for (const [on, puts, open] of [
      ['live', (ms: number) => pro.tapOn('follow', mill, ms), () => isOn(mill)], ['chief', (ms: number) => pro.tap(360, 354, ms), () => pro.screen.mic && !pro.screen.line],
    ] as const) {
      pro.swipe(on === 'live' ? 'left' : 'right')
      await until(on, () => (on === 'live' ? pro.screen.page === 'live' : pro.screen.page === 'chief') || null, 6_000, 20)
      await sleep(800)
      for (const isUp of [true, false]) {
        const from = pro.log.length, at = Date.now()
        puts(3_000)
        await until(isUp ? 'it to be open' : 'it to be over', () => (isUp ? open() : !pro.screen.talk && !pro.screen.mic) || null, 6_000, 5)
        console.log(`${on}, ${isUp ? 'picked up' : 'hung up'} ${Date.now() - at} ms after the finger came`)
        await sleep(Math.max(0, at + 4_500 - Date.now()))
        // It stays as it is once the finger has left, on the same screen.
        expect([pro.screen.page === 'listen' ? 'chief' : pro.screen.page, isUp ? open() : !pro.screen.talk && !pro.screen.mic], pro.log.slice(from).join('\n')).toEqual([on, true])
      }
    }
    expect([quiet(), pro.heard.length, world.allGiven(mill).length], 'quiet, a voice, or something sent').toEqual([before, heard, sent])
    pro.swipe('left')
    await until('LIVE', () => pro.screen.page === 'live' || null, 6_000, 20)
  }, 90_000)

  it('a press on the tile of the open line sends what they have said at once, and that was it: its answer is green, and a press says it', async () => {
    failure()
    const had = world.allGiven(docs).length, n = pro.heard.length
    await picksUp(docs)
    await pro.says('Count the pages, please.')
    const from = Date.now()
    press(docs)
    await until('the line to be over', () => !pro.screen.talk || null, 2_000, 5)
    await until('it to have that', () => world.allGiven(docs).length > had || null, 20_000, 5)
    console.log(`by a press the agent has it after ${Date.now() - from} ms`)
    expect(world.allGiven(docs).slice(had)).toEqual(['Count the pages, please.'])
    await until('its key to be green', () => pro.screen.news.includes(docs) || null, 30_000, 10)
    await sleep(2_500)
    expect([pro.heard.length, pro.screen.mic], 'said on a line that is over').toEqual([n, false])
    expect((await presses(docs)).text).toMatch(/count the pages/i)
    await until('its microphone to be open', () => isOn(docs) || null, 3_000, 5)
    // They answer, without another press.
    const m = pro.heard.length
    await says(docs, 'And the pictures too.')
    expect((await hears(docs, m)).text).toMatch(/pictures/)
    await hangsUp(docs)
  }, 180_000)

  it('the next tile while they still speak: each has its own words, and only the one they are with speaks', async () => {
    failure()
    const [atHarbor, atDocs] = [world.allGiven(harbor).length, world.allGiven(docs).length]
    await picksUp(harbor)
    await pro.says('Put the crane on the left and')
    press(docs)
    await until('its microphone to be open on that line', () => isOn(docs) || null, 20_000, 5)
    const n = pro.heard.length
    await pro.says('Read the second chapter again.')
    expect((await hears(docs, n)).text).toMatch(/second chapter/)
    await until('both to have their words', () => (world.allGiven(harbor).length > atHarbor && world.allGiven(docs).length > atDocs) || null, 20_000, 10)
    expect(world.allGiven(harbor).slice(atHarbor)).toEqual(['Put the crane on the left and'])
    expect(world.allGiven(docs).slice(atDocs)).toEqual(['Read the second chapter again.'])
    await until('the first to be green', () => pro.screen.news.includes(harbor) || null, 30_000, 20)
    expect((await presses(harbor)).text).toMatch(/crane/)
    await hangsUp(harbor)
  }, 180_000)

  it('others talk beside the Pro once the line is open by itself: nobody gets that, nobody answers, and the line is over as if nothing had been said', async () => {
    failure()
    await picksUp(harbor)
    const n = pro.heard.length, answers = (): number => pro.heard.slice(n).filter(({ text }) => !/^considering: /.test(text)).length
    await says(harbor, 'Paint the boat white.')
    await hears(harbor, n)
    await until('its microphone to be open', () => isOn(harbor) || null, 3_000, 5)
    const at = Date.now(), had = world.allGiven(harbor).length
    await sleep(4_000)
    await pro.says('Are you coming to lunch?')
    await sleep(6_000)
    if (isOn(harbor)) await pro.says('Close that door behind you.')
    await until('the line to be over', () => !pro.screen.talk || null, 60_000, 20)
    console.log(`with others beside it: over ${Date.now() - at} ms after its answer`)
    expect(Date.now() - at, 'the room gave it more time').toBeLessThan(LINE_MS + 5_000)
    await sleep(2_000)
    expect([world.allGiven(harbor).length, answers()]).toEqual([had, 1])
  }, 120_000)

  it('a press on the one that speaks hangs up, and one more picks up; and what the agent writes into their words is said behind them', async () => {
    failure()
    const n = pro.heard.length
    await says(docs, 'Go through the whole of it once more, from the first page to the last one, and tell me then what you would change in it, please.')
    await until('it to speak', () => (pro.screen.light === 'speaks' && pro.screen.line === docs) || null, 40_000, 5)
    await sleep(1_500)
    press(docs)
    await until('the line to be over', () => (!pro.screen.talk && pro.screen.light !== 'speaks') || null, 1_000, 2)
    expect((await until('the Pro to say what came of that clip', () => pro.heard[n] ?? null, 3_000, 5)).ok, 'heard to its end').toBe(false)
    await sleep(2_000)
    expect([pro.screen.talk, pro.screen.mic], 'open again by itself').toEqual([false, false])
    await picksUp(docs)
    const end = await world.works(docs, undefined, '', async (order) => { await pro.says(order) })
    await until('its microphone to be open', () => isOn(docs) || null, 20_000, 5)
    const m = pro.heard.length, had = world.allGiven(docs).length, all = 'And then the … last page as well.'
    await pro.says(all, 0)
    await end('The first page is shorter now.')
    await sleep(3_500)
    expect([pro.heard.length, isOn(docs)], 'said into their words, or shut').toEqual([m, true])
    await pro.says(all, 1)
    await until('it to have their words', () => world.allGiven(docs).length > had || null, 30_000, 10)
    expect(world.allGiven(docs).slice(had)).toEqual([all.replace(' … ', ' ')])
    await until('what it had written, or its answer to them, to be heard', () => pro.heard.slice(m).some(({ text }) => /shorter now|last page/.test(text)) || null, 40_000, 20)
    await rests()
  }, 180_000)

  it('they leave with words on their lips: those go, and its answer waits as green; the light is Chief\'s', async () => {
    failure()
    const had = world.allGiven(mill).length
    await picksUp(mill)
    await pro.says('Turn the wheel once.')
    const n = pro.heard.length
    pro.swipe('right')
    await until('it to have their words', () => world.allGiven(mill).length > had || null, 20_000, 10)
    expect(world.allGiven(mill).slice(had)).toEqual(['Turn the wheel once.'])
    await until('its answer to be green', () => pro.screen.news.includes(mill) || null, 30_000, 20)
    expect(pro.heard.slice(n).map(({ text }) => text), 'an agent on the light').toEqual([])
    await rests()
    pro.swipe('left')
    await until('LIVE', () => pro.screen.page === 'live' || null, 5_000, 20)
    await sleep(800)
    expect((await presses(mill)).text).toMatch(/wheel/)
    await hangsUp(mill)
  }, 180_000)

  it('the cable is out in the middle of a sentence: nothing of it goes, no line is open as it is back, and the next one works', async () => {
    failure()
    const had = world.allGiven(harbor).length
    await picksUp(harbor)
    void pro.says('Open the big gate and leave it open for the whole of the night.').catch(() => {})
    await sleep(1_200)
    await pro.unplug()
    await sleep(2_500)
    await pro.plug()
    await until('the light', () => pro.screen.page !== 'off' || null, 60_000, 50)
    await sleep(4_000)
    expect([world.allGiven(harbor).length, pro.screen.talk, pro.screen.mic]).toEqual([had, false, false])
    if (pro.screen.page !== 'live') pro.swipe('left')
    await until('three tiles', () => (pro.screen.page === 'live' && pro.screen.hits.filter(({ action }) => action === 'follow').length === 3) || null, 20_000, 50)
    await sleep(800)
    await says(harbor, 'Leave the gate shut.')
    await hangsUp(harbor)
  }, 180_000)

  // As they did it at 15:31 on 30 December: all that they had cut off stayed green.
  it('green ones pressed one after another, each while the one before still speaks: what they cut off is green no more', async () => {
    failure()
    const three = [harbor, docs, mill], ends: Array<(text: string) => Promise<void>> = []
    for (const one of three) if (pro.screen.news.includes(one)) { await presses(one); await hangsUp(one) }
    for (const one of three) {
      ends.push(await world.works(one, undefined, '', async (order) => { await picksUp(one); await pro.says(order) }))
      await hangsUp(one)
    }
    for (const [i, end] of ends.entries()) await end(`Part ${i + 1} is done, from the first page to the last one, and it stands where the last one stood before, with all that belongs to it.`)
    await until('all three to be green', () => three.every((one) => pro.screen.news.includes(one)) || null, 45_000, 20)
    await rests()
    for (const [i, one] of three.entries()) {
      press(one)
      await until('it to speak, with its tile lit', () => (pro.screen.light === 'speaks' && pro.screen.line === one) || null, 15_000, 5)
      await sleep(3_000)
      expect(pro.screen.light, 'too short to be cut off').toBe('speaks')
      if (i) expect(pro.screen.news, 'what they cut off is green still').not.toContain(three[i - 1])
    }
    await hangsUp(mill)
    await sleep(3_000)
    expect(pro.screen.news.filter((one) => three.includes(one))).toEqual([])
  }, 300_000)
})
