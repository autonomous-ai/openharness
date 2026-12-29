/**
 * Two people with a Chief each, at two desks of one room, at random moments that nobody wrote down: each asks, answers, orders and takes back, says
 * something to the other and answers that, and whatever is said there, by them or by a Chief, is in the other's microphone where that is open. Each has
 * words of their own for the same thing, so that what an agent got tells whose words it were: none ever gets the other's, nor what was no word to
 * Chief at all. `CHIEF_STEPS` makes it a longer day; `CHIEF_APART` is how much of a voice is left at the other desk (0.25: 12 dB lower, a few metres).
 *
 * It is a measure, and runs only where a day is asked for by its `CHIEF_SEED`: of what they say while both are in a talk, one sentence in seventy still
 * goes to the wrong agent (2026-12-30). So it does as long as a Chief has heard nobody else there, or does not know how loud its own person is.
 */
import { describe, expect, it } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const SEED = Number(process.env.CHIEF_SEED), STEPS = Number(process.env.CHIEF_STEPS ?? 30), APART = Number(process.env.CHIEF_APART ?? 0.25)
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** Never the same word for both. `aside`: an answer to the other person, and to no Chief. */
const KIM = { name: 'Kim', agent: 'site', yes: ['Yes.', 'Yes, print it.', 'Okay.'], no: ['No.', 'Not yet.'], later: ['Later.'], asks: ['What waits?', 'How is it going?'], thanks: ['Thanks.'], back: ['No, wait.'], says: ['Are we going for lunch?', 'Did you see the game?'], aside: ['Yep.'], unit: 'title' }
const NOA = { name: 'Noa', agent: 'shop', yes: ['Yeah.', 'Yeah, print it.', 'Sure.'], no: ['Nope.', 'Not now.'], later: ['Ask me later.'], asks: ['What is waiting?', 'How is everything?'], thanks: ['Thank you.'], back: ['Wait, no.'], says: ['Do you want a coffee?', 'Is it still raining?'], aside: ['Yup.'], unit: 'price' }
type Who = typeof KIM
/** With an end on both sides, so that "no" is not in "wait, no way". */
const plain = (words: string): string => ` ${words.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
interface Side extends Who { world: ChiefWorld; id: string; toChief: Set<string>; passed: number; things: number; orders: number }

describe.skipIf(!REAL_CLAUDE || !SEED)('Two people in one office', () => {
  it(`are each obeyed by their own Chief alone, in ${STEPS} steps each that nobody wrote down: seed ${SEED}, ${APART} of a voice at the other desk`, async () => {
    let state = SEED
    const roll = (): number => { state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296; return state / 4_294_967_296 }, one = <T>(all: readonly T[]): T => all[Math.floor(roll() * all.length)]!
    const diary: string[] = [], began = Date.now(), wrong: string[] = []
    const note = (line: string): void => { diary.push(`${((Date.now() - began) / 1_000).toFixed(1).padStart(6)} ${line}`) }
    const sides = await Promise.all([KIM, NOA].map(async (who): Promise<Side> => {
      const world = await ChiefWorld.start(), mind = new StoryMind([], [{ when: /going|everything/i, answer: ['It still runs, and nothing is wrong.'] }, { when: /./, answer: ['It is all as it was.'] }]), toChief = new Set<string>()
      world.backend.speechStream = { wordMs: 40, finalMs: 200 }
      world.relay.mind = mind.mind
      // As the real one does it: their own words to their Chief are Chief's, and what others say, or they to others, is the room's.
      world.relay.whom = (heard) => (toChief.has(heard) ? 0.95 : 0.12)
      const id = await world.agent(who.agent)
      await world.plug()
      world.pro.setQuiet(true)
      return Object.assign({ ...who, world, id, toChief, passed: 0, things: 0, orders: 0 }, { mind }) as Side & { mind: StoryMind }
    })) as Array<Side & { mind: StoryMind }>
    const other = (side: Side): Side => sides.find((one) => one !== side)!
    /** What is said at one desk is heard at the other, where a microphone is open and nothing is being said or thought. */
    const across = (from: Side, words: string): void => {
      const { world } = other(from), { pro } = world
      if (!pro.isListening || pro.speaking || pro.thinking !== null) return
      note(`    at ${other(from).name}'s Pro too`)
      world.tell(words, pro, APART)
    }
    const says = (side: Side, words: string, isToChief = true): void => {
      if (isToChief) side.toChief.add(words)
      note(`${side.name}${isToChief ? '' : ` to ${other(side).name}`}: ${words}`)
      // Beside their own Pro it is as loud as ever, whomever it is for.
      if (isToChief || side.world.pro.isListening) side.world.tell(words)
      across(side, words)
    }
    let isOver = false
    const table = sides.map(async (side) => {
      while (!isOver) {
        const said = side.world.pro.heard[side.passed]
        if (said) { side.passed++; note(`  ${side.name}'s Chief: ${said.text}`); across(side, said.text) }
        await sleep(15)
      }
    })
    /** What each agent got is that of its own person. */
    const got = new Map<string, number>()
    const look = (): void => {
      for (const side of sides) {
        const all = side.world.allGiven(side.id), theirs = other(side)
        for (const text of all.slice(got.get(side.name) ?? 0)) {
          const quoted = /What I said aloud to Chief: "([^]*)"\s*$/.exec(text)?.[1] ?? text.split('\n')[0]!, words = plain(quoted)
          note(`      → ${side.agent}: ${text.replace(/\s*\n\s*/g, ' / ')}`)
          /** One of these sentences is in it, as a whole. */
          const has = (all: Iterable<string>): boolean => [...all].some((one) => words.includes(plain(one)))
          const not = has([...side.says, ...side.aside]) || (!has(side.toChief) && has([...theirs.yes, ...theirs.no, ...theirs.later, ...theirs.asks, ...theirs.back, ...theirs.says, ...theirs.aside]))
          if (not || words.includes(` ${theirs.unit} `)) {
            // The step in which it took those words for its own person's.
            const steps = side.world.why(60).split('\n'), at = steps.findLastIndex((line) => line.startsWith('They said: ') && words.includes(plain(line.slice('They said: '.length))))
            wrong.push(`${side.agent} of ${side.name} got “${text.split('\n')[0]}” by “${quoted}”\n${diary.slice(-22).join('\n')}\n     how:\n${(at < 0 ? steps.slice(-20) : steps.slice(Math.max(0, at - 6), at + 9)).map((line) => `     ${line}`).join('\n')}`)
          }
        }
        got.set(side.name, all.length)
      }
    }
    const day = async (side: Side & { mind: StoryMind }): Promise<void> => {
      const { world, mind } = side, { pro } = world
      for (let step = 0; step < STEPS && wrong.length < 2; step++) {
        await sleep(200 + roll() * 2_800)
        if (!pro.rows.length && roll() < 0.9) {
          const thing = `${side.name === 'Kim' ? 'poster' : 'label'} ${++side.things}`
          mind.brings.push({ when: `The ${thing} `, open: { kind: 'ship', topic: thing.replace(/^./, (first) => first.toUpperCase()), question: `Print the ${thing}?`, options: ['Print it now', 'Wait with it'], spoken: `The ${thing} is ready. Print it?` } })
          // An agent that is at work on their last order asks later.
          await world.says(side.id, `The ${thing} is ready. Should I print it?`).catch(() => { note(`      ${side.agent} is at work`) })
          await until('it to wait', () => pro.rows.length > 0 || null, 30_000, 20).catch(() => {})
        }
        // They speak where they are heard: into an open microphone, over their Chief, or after a tap.
        await until('to be heard', () => pro.isListening || pro.isSpeaking || !pro.talk || null, 30_000, 10).catch(() => { wrong.push(`${side.name}'s light thinks for 30 s\n${diary.slice(-20).join('\n')}`) })
        const last = pro.talk ? pro.heard.at(-1)?.text ?? '' : '', does = roll()
        if (does < 0.12) {
          says(side, one(side.says), false)
          await sleep(500 + roll() * 900)
          const they = other(side)
          // Nobody says "yup" to a colleague while their own Chief waits for a yes: whose that was, nobody could tell.
          const isAsked = they.world.pro.talk !== null && /\?$/.test(they.world.pro.heard.at(-1)?.text ?? '')
          if (roll() < 0.8 && !isAsked && (they.world.pro.isListening || !they.world.pro.talk)) says(they, one(they.aside), false)
        } else if (/\?$/.test(last) && pro.isListening) says(side, one([...side.yes, ...side.yes, ...side.no, ...side.no, ...side.later, ...side.back]))
        else if (does < 0.55 && pro.rows.length) { note(`${side.name} picks what waits`); pro.pick(pro.rows[0]!.id) }
        else if (does < 0.68) says(side, `Tell ${side.agent} to use ${side.unit} ${++side.orders}.`)
        else says(side, one([...side.asks, ...side.asks, ...side.thanks, ...side.back]))
        look()
      }
    }
    try {
      await Promise.all(sides.map((side) => day(side)))
      await sleep(8_000)
      look()
      for (const side of sides) for (let n = 1; n <= side.orders; n++) {
        const times = side.world.allGiven(side.id).filter((text) => new RegExp(`\\b${side.unit} ${n}\\b(?!\\d)`, 'i').test(text.split('\n')[0]!)).length
        if (times > 1) wrong.push(`${side.agent} was told of ${side.unit} ${n} ${times} times`)
      }
      expect(sides.flatMap(({ world }) => world.pro.broken), 'the contract on the cable').toEqual([])
      if (process.env.CHIEF_OFFICE) console.log(diary.join('\n'))
    } catch (error) {
      console.log(diary.slice(-60).join('\n'))
      throw error
    } finally {
      isOver = true
      await Promise.all([...table, ...sides.map(({ world }) => world.close())])
    }
    expect(wrong, `${wrong.length} wrong in this day`).toEqual([])
  }, 1_500_000)
})
