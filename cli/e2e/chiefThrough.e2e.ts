/**
 * When a turn on the light is over (devices/harness-pro/docs/chief.md, `chief.heard {hold}`): they stop in the middle of a sentence to think, and it stays one; they are through,
 * and Chief answers as fast as ever. The Pro is its real firmware, in its simulator (realPro.ts), with everything behind the port real too but the recognizer and the models.
 * What counts: nothing is sent, or answered, of a sentence that they had not finished; and whoever is through does not wait for a model that is slow or gone.
 *
 *     PRO_SIM=<file> E2E_BUNDLE_PATH=<cli.js> npx vitest run --config vitest.e2e.config.ts e2e/chiefThrough.e2e.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { said, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { RealPro } from './harness/realPro.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** As one reads it: a mark at its end, and nothing that hangs in the air. */
const reads = (words: string): number => (/[.!?]$/.test(words.trim()) && !/\b(?:and|or|to|the|that|uhm)[.,]?$/i.test(words.trim()) ? 1 : 0.03)

describe.skipIf(!REAL_CLAUDE || !process.env.PRO_SIM)('The end of what they say on the light', () => {
  let world: ChiefWorld, pro: RealPro, docs: string, mill: string
  const story = new StoryMind()
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = story.mind
    ;[docs, mill] = await Promise.all(['docs', 'mill'].map((name) => world.agent(name))) as [string, string]
    // An order goes to whom it names, in their words.
    // As the model writes an order: without whom it is for.
    story.hears.push({ when: /^tell (docs|mill)\b/i, answer: (look) => {
      const [, agent, first, rest] = /^tell (\w+) (?:to |that )?(.)(.*)$/i.exec(said(look))!
      return [{ use: 'tell', input: { agents: [agent!.toLowerCase()], message: `${first!.toUpperCase()}${rest}`, words: said(look) } }, 'Okay.']
    } })
    pro = await RealPro.open(world)
    await pro.plug()
    await until('the light', () => pro.screen.page === 'chief' || null, 60_000, 50)
    pro.hold()
    await sleep(2_500)
  }, 200_000)
  afterAll(async () => { await pro?.close(); await world?.close() })
  /** The talk is over, and a tap is a new one again: of two by habit the second is none. */
  const ends = async (): Promise<void> => {
    if (pro.screen.talk) pro.tap()
    await until('the talk to be over', () => (!pro.screen.talk && !pro.screen.mic) || null, 40_000, 20)
    await sleep(1_500)
  }
  beforeEach(async () => {
    world.relay.throughs = reads
    await ends()
  }, 60_000)
  const failure = (): void => { onTestFailed(() => { console.log(`---- the Pro\n${pro.log.slice(-60).join('\n')}\n---- why\n${world.why(16)}\n---- pauses\n${world.log.split('\n').filter((line) => /paused ·|voice stream/.test(line)).slice(-12).join('\n')}`) }) }
  /** They tap the light, and talk. */
  const begins = async (): Promise<void> => {
    pro.tap()
    await until('it to listen', () => (pro.screen.mic && pro.screen.talk) || null, 15_000, 10)
  }
  /** They say [all] in as many goes as it has parts, and think for so many [seconds] between them. How long after the last word its microphone was shut. */
  const says = async (all: string, ...seconds: number[]): Promise<number> => {
    for (const [i] of all.split(' … ').entries()) {
      if (i) {
        await sleep(seconds[i - 1]! * 1_000)
        expect(pro.screen.mic, `cut off after “${all.split(' … ').slice(0, i).join(' ')}”`).toBe(true)
      }
      await pro.says(all, i)
    }
    const from = Date.now()
    await until('its microphone to be shut', () => !pro.screen.mic || null, 12_000, 5)
    return Date.now() - from
  }

  it.each([
    ['Tell docs to … move the map to the left.', [1.7], /^move the map to the left\.?$/i],
    ['Tell docs that the lighthouse … uhm … goes to the north side.', [1.4, 2.6], /^the lighthouse uhm goes to the north side\.?$/i],
    ['Tell mill to stop the big wheel and … to oil it before … the evening.', [2.2, 3.1], /^stop the big wheel and (?:to )?oil it before the evening\.?$/i],
  ] as const)('one sentence with their thinking in it goes once, and whole: %s', async (all, seconds, is) => {
    failure()
    const agent = /mill/.test(all) ? mill : docs, had = world.allGiven(agent).length, talks = world.relay.of('talk').length
    await begins()
    const ms = await says(all, ...seconds), whole = all.replaceAll(' … ', ' ')
    console.log(`shut ${ms} ms after the last word: “${whole}”`)
    await until('that agent to have it', () => world.allGiven(agent).length > had || null, 20_000, 20)
    await sleep(2_500)
    expect(world.allGiven(agent).slice(had).map((text) => text.split('\n')[0])).toEqual([expect.stringMatching(is)])
    // Nothing of it was answered before they had said it all.
    expect(world.relay.of('talk').slice(talks).map(said).filter((words) => words !== '' && words !== whole)).toEqual([])
  }, 60_000)

  it('who is through does not wait: its microphone shuts as soon after the last word as before', async () => {
    failure()
    const took: number[] = []
    for (const words of ['Tell docs to stop.', 'Tell mill to go on.', 'Tell docs to begin anew.']) {
      await begins()
      took.push(await says(words))
      await sleep(1_500)
      await ends()
    }
    console.log(`shut after ${took.join(', ')} ms`)
    // 1.1 s, a little more on a loaded computer; with no reading it would be 2.6.
    expect(Math.max(...took)).toBeLessThan(1_900)
  }, 90_000)

  // "Yes" was sent, and then came "but not Europe".
  it('a yes that goes on is no yes until they have said it all', async () => {
    failure()
    story.brings.push({ when: 'The page is ready', open: { kind: 'ship', topic: 'Page', question: 'The page: put it up?', options: ['Yes, put it up', 'No, wait'], spoken: 'The page is ready. Put it up?' } })
    await world.says(docs, 'The page is ready. Put it up?')
    await until('it to wait', () => world.decisions().some(({ topic, how }) => topic === 'Page' && !how) || null, 45_000, 50)
    await until('its row to be on the Pro', () => pro.frames.findLast(({ m }) => m.t === 'chief.list')?.m.total === 1 || null, 10_000, 20)
    await sleep(500)
    const had = world.allGiven(docs).length
    await begins()
    await until('Chief to have asked', () => pro.heard.some(({ text, ended }) => /Put it up/.test(text) && ended) || null, 20_000, 20)
    await until('it to listen again', () => pro.screen.mic || null, 5_000, 10)
    world.relay.throughs = (words) => (/^yes,?$/i.test(words.trim()) ? 0.1 : reads(words))
    await pro.says('Yes, … but not in Europe.', 0)
    await sleep(2_000)
    expect([pro.screen.mic, world.allGiven(docs).slice(had)], 'the yes went by itself').toEqual([true, []])
    await pro.says('Yes, … but not in Europe.', 1)
    await until('its microphone to be shut', () => !pro.screen.mic || null, 12_000, 5)
    await sleep(4_000)
    for (const text of world.allGiven(docs).slice(had)) expect(text).toMatch(/Europe/)
  }, 120_000)

  it.each([['gone', { status: 500 }], ['slow', 6_000]] as const)('with the model %s nobody is cut off at a breath, and nobody waits for it: half a sentence has two seconds and a half', async (_, is) => {
    failure()
    if (typeof is === 'number') { world.relay.throughMs = is; onTestFinished(() => { world.relay.throughMs = 0 }) } else world.relay.throughs = () => is
    const had = world.allGiven(docs).length
    await begins()
    const ms = await says('Tell docs to … draw the harbor again.', 1.6)
    console.log(`shut ${ms} ms after the last word`)
    expect(ms).toBeGreaterThan(1_000)
    expect(ms).toBeLessThan(3_300)
    await until('docs to have it', () => world.allGiven(docs).length > had || null, 25_000, 20)
    expect(world.allGiven(docs).slice(had)).toHaveLength(1)
    expect(world.allGiven(docs).at(-1)).toMatch(/draw the harbor again/i)
  }, 60_000)

  it('a tap in the wait is the end at once, and a microphone that they left in the middle of a word shuts by itself', async () => {
    failure()
    await begins()
    await pro.says('Tell docs that the … second map', 0)
    await sleep(1_500)
    expect(pro.screen.mic).toBe(true)
    const from = Date.now()
    pro.tap()
    await until('its microphone to be shut', () => !pro.screen.mic || null, 1_000, 2)
    console.log(`shut ${Date.now() - from} ms after the tap`)
    await sleep(3_000)
    await ends()
    await begins()
    await pro.says('Tell mill that the … other wheel', 0)
    const left = Date.now()
    await until('its microphone to be shut', () => !pro.screen.mic || null, 12_000, 5)
    console.log(`shut ${Date.now() - left} ms after they left`)
    expect(Date.now() - left).toBeLessThan(6_000)
  }, 90_000)

  it('the cable out in the middle of the wait, and Harness that starts again in it: nothing is sent, and they can talk again', async () => {
    failure()
    const had = [docs, mill].map((one) => world.allGiven(one).length)
    await begins()
    await pro.says('Tell docs to throw away … the old map.', 0)
    await sleep(1_300)
    await pro.unplug()
    await sleep(1_500)
    await pro.plug()
    await until('the light', () => pro.screen.page === 'chief' || null, 60_000, 50)
    await sleep(6_000)
    expect([docs, mill].map((one, i) => world.allGiven(one).slice(had[i]))).toEqual([[], []])
    await begins()
    await says('Tell mill to go on with the small wheel.')
    await until('mill to have it', () => world.allGiven(mill).length > had[1]! || null, 25_000, 20)
  }, 180_000)
})
