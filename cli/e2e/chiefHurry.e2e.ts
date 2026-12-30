/**
 * A talk in a hurry. Every fault that left a person with nothing for half a minute was one of time: they had gone on just as something of
 * Chief's was on its way. So here they do not wait: they say one thing after another, tap, and pick, at moments nobody chose, while what
 * they said is made out late and the model takes its time. After each such rush they ask something plain, and that is answered. And an
 * order reaches its agent once.
 *
 * `CHIEF_SEED=1,2,3` and `CHIEF_RUSHES=40` go other ways. The world is that of chief.e2e.ts.
 */
import { describe, expect, it } from 'vitest'
import { said, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const SEEDS = process.env.CHIEF_SEED?.split(',').map(Number) ?? [7]
const RUSHES = Number(process.env.CHIEF_RUSHES ?? 16)
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** The longest they wait for the answer to something plain: its last word is made out late, and the model is slow. */
const ANSWER_MS = 16_000
const PLAIN = 'How many orders came in?', ANSWER = 'Four came in this morning.'

/** The same moments for the same seed, as far as the computer keeps up. */
function dice(seed: number): () => number {
  let at = seed * 7_919
  return () => (at = at * 48_271 % 2_147_483_647) / 2_147_483_647
}

describe.skipIf(!REAL_CLAUDE)('A talk in a hurry', () => {
  it.each(SEEDS)(`leaves nobody waiting, in ${RUSHES} rushes that nobody wrote down: seed %i`, async (seed) => {
    const roll = dice(seed), one = <T>(all: readonly T[]): T => all[Math.floor(roll() * all.length)]!
    const world = await ChiefWorld.start(), story = new StoryMind(), { pro, backend, relay } = world
    const from = Date.now(), diary: string[] = [], wrong: string[] = []
    const note = (line: string) => { diary.push(`${((Date.now() - from) / 1_000).toFixed(1)} s · ${line}`) }
    let orders = 0
    try {
      const site = await world.agent('site'), shop = await world.agent('shop')
      story.hears.push({ when: /orders came in/i, answer: [ANSWER] }, { when: /pictures/i, answer: ['Two of them are in.'] })
      relay.mind = async (look) => {
        if (look.session === 'talk' && !look.results.length && said(look)) await sleep(one([0, 0, 300, 1_500, 4_500]))
        return story.mind(look)
      }
      await world.plug()
      let heard = 0, refused = 0
      const listen = () => {
        for (; heard < pro.heard.length; heard++) diary.push(`${((pro.heard[heard]!.began - from) / 1_000).toFixed(1)} s · Chief: ${pro.heard[heard]!.text}`)
        for (; refused < pro.refused.length; refused++) note(`the Pro took no clip ${pro.refused[refused]!.id % 1_000}: ${pro.refused[refused]!.why}`)
      }
      /** They can speak: the microphone is open, or they stop Chief, or begin. While the light thinks nobody is heard. */
      const maySpeak = () => pro.isListening || pro.isSpeaking || !pro.talk
      const say = async (words: string) => {
        await until(`to be heard again, before “${words}”`, () => maySpeak() || null, 40_000, 5)
        listen()
        note(`they${pro.isSpeaking ? ', over Chief' : ''}: ${words}`)
        world.tell(words)
        // How late the last word of what they say next is made out: that stream opens with the microphone.
        backend.speechStream = { wordMs: 20, finalMs: one([20, 20, 300, 700, 1_400]) }
      }
      for (let rush = 0; rush < RUSHES && wrong.length < 3; rush++) {
        if (rush % 3 === 0) {
          const lamp = `Lamp ${rush + 1}`
          story.brings.push({ when: `${lamp} is ready`, open: { kind: 'other', topic: lamp, question: `Hang up ${lamp}?`, options: ['Yes, hang it up', 'Not now'], spoken: `${lamp} is ready. Hang it up?` } })
          await world.goesOn(site, `${lamp} is ready. Should I hang it up?`)
          await until('it to wait', () => pro.rows.some(({ topic }) => topic === lamp) || null, 30_000, 20)
        }
        for (let step = 1 + Math.floor(roll() * 4); step > 0; step--) {
          const does = roll()
          if (does < 0.12) { listen(); note('a tap'); pro.touch() }
          else if (does < 0.24 && pro.rows.length) { listen(); note('they pick what waits'); pro.pick(pro.rows[0]!.id) }
          else await say(one(['Yes.', 'Yes.', 'No.', 'Are the pictures in?', PLAIN, 'Hmm.', 'That was my phone, sorry.', `Tell shop to use title ${++orders}.`, 'What waits?', 'Later.', 'Which one is that?']))
          await sleep(one([0, 60, 150, 300, 500, 800, 1_300, 2_500, 4_200]) + roll() * 60)
        }
        // They have calmed down. Where the microphone is shut for good, or the talk is over, they begin anew.
        if (pro.talk && !maySpeak()) await until('the light to rest', () => maySpeak() || null, 40_000, 5).catch(() => { wrong.push(`the light thinks for 40 s\n${diary.slice(-14).join('\n')}`) })
        const since = pro.heard.length
        await say(PLAIN)
        const asked = Date.now()
        await until('an answer', () => pro.heard.slice(since).some(({ text }) => text.includes(ANSWER)) || null, ANSWER_MS, 20).catch(() => {
          listen()
          wrong.push(`“${PLAIN}” had no answer in ${ANSWER_MS / 1_000} s: ${pro.talk ? 'the talk is on' : 'the talk is over'}, ${pro.speaking ? 'it speaks' : pro.thinking ? 'it thinks' : pro.isListening ? 'it listens' : 'dark'}\n    ${diary.slice(-16).join('\n    ')}`)
          console.log(`---- it began at ${new Date(from).toISOString()}\n---- why\n${world.why(9)}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\] talk|cable: (?:chief|voice)/.test(line)).slice(-34).join('\n')}`)
        })
        listen()
        note(`answered after ${Date.now() - asked} ms`)
        await until('the light to rest', () => (!pro.speaking && pro.thinking === null) || null, 30_000, 20)
        pro.hangUp()
        await sleep(600)
      }
      await sleep(4_000)
      const got = world.allGiven(shop)
      for (let n = 1; n <= orders; n++) {
        const times = got.filter((text) => new RegExp(`\\btitle ${n}\\b(?!\\d)`).test(text.split('\n')[0]!)).length
        if (times > 1) wrong.push(`shop was told of title ${n} ${times} times`)
      }
      expect(pro.broken, 'the contract on the cable').toEqual([])
    } catch (error) {
      console.log(`---- the rush\n${diary.slice(-30).join('\n')}\n---- why\n${world.why(10)}`)
      throw error
    } finally { await world.close() }
    expect(wrong).toEqual([])
  }, 1_500_000)
})
