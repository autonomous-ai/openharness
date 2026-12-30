/**
 * A walk through LIVE that nobody wrote down: four agents, and a person who presses, talks, stops to think, presses another in the middle of a sentence, cuts one off, goes to
 * the light and back and pulls the cable, while others talk beside the Pro and the agents answer when it suits them. What was cut off, lost or sent to the wrong one on the
 * owner's own desk came each time of an order of things no story had. The same few rules hold after each step: every agent has what was said on its line, whole, once and in
 * order, and nothing else; nothing that others said went to anybody; nobody speaks but the one whose line is open (the stand-in for the Pro holds that); and what came of their
 * words was heard, or its key is green.
 *
 * `CHIEF_SEED=1,2,3` and `CHIEF_STEPS=100` walk other ways, one after another. The world is that of chief.e2e.ts.
 */
import { describe, expect, it } from 'vitest'
import { random } from '../src/testing/seeded.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const SEEDS = process.env.CHIEF_SEED?.split(',').map(Number) ?? [11]
const STEPS = Number(process.env.CHIEF_STEPS ?? 40)
const AGENTS = ['site', 'shop', 'docs', 'radio']
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const COLOURS = ['blue', 'red', 'green', 'white'], VERBS = ['Paint', 'Move', 'Count', 'Oil']
/** As one reads it: a mark at its end. */
const reads = (words: string): number => (/[.!?]$/.test(words.trim()) ? 1 : 0.03)

describe.skipIf(!REAL_CLAUDE)('LIVE on a walk', () => {
  it.each(SEEDS)(`gives each agent what was said on its line and nothing else, in ${STEPS} steps that nobody wrote down: seed %i`, async (seed) => {
    const roll = random(seed), one = <T>(all: readonly T[]): T => all[Math.floor(roll() * all.length)]!, between = (from: number, to: number): number => Math.round(from + roll() * (to - from))
    const world = await ChiefWorld.start(), { pro } = world, diary: string[] = [], wrong: string[] = [], from = Date.now()
    const ids = new Map<string, string>(), nameOf = (id: string | null): string => [...ids].find(([, one]) => one === id)?.[0] ?? 'nobody'
    /** What each is to have, in this order; how much of it was there as they last heard, cut off or typed; and who is at work until they are let go. */
    const due = new Map<string, string[]>(AGENTS.map((name) => [name, []])), known = new Map<string, number>(), atWork = new Map<string, (text: string) => Promise<void>>()
    /** Nobody has said a word on this line since its press: what is said is theirs, whoever says it. */
    let isFresh = false, n = 0
    const note = (line: string) => { diary.push(`${((Date.now() - from) / 1_000).toFixed(1).padStart(6)} ${line}`) }
    const amiss = (what: string) => { note(`!! ${what}`); wrong.push(`${what}\n    ${diary.slice(-Number(process.env.CHIEF_DIARY ?? 12)).join('\n    ')}\n    why:\n    ${world.why(8).replace(/\n/g, '\n    ')}`) }
    const isOn = (): boolean => pro.line !== null && pro.isListening

    const listens = async (id: string) => { await until(`${nameOf(id)} to listen`, () => (pro.line === id && pro.isListening) || pro.talk === null || null, 20_000, 10) }
    const press = async (name = one(AGENTS)) => {
      const id = ids.get(name)!, isOpen = pro.line === id && pro.isListening, isGreen = pro.news.includes(id) && !isOpen
      note(`they press ${name}${isGreen ? ', which is green' : isOpen ? ', whose line is open' : ''}`)
      pro.tile(id)
      isFresh = !isGreen && !isOpen
      if (!isOpen) await listens(id)
    }
    /** They are on a line: a press where they are on none. */
    const picksUp = async (): Promise<string | null> => {
      for (let i = 0; i < 3 && !isOn(); i++) { await press(); await sleep(400) }
      return isOn() ? pro.line : null
    }
    const sentence = (thinks: boolean): string => `${one(VERBS)} boat ${++n}${thinks ? ' …' : ''} ${one(COLOURS)}${thinks && roll() < 0.5 ? ', … and number it' : ''}.`
    /** What they say goes to the line that is open, whole, whatever ends it. */
    const goes = (id: string, words: string) => { due.get(nameOf(id))!.push(words.replaceAll(' … ', ' ')); isFresh = false }
    const says = async (words: string) => {
      const id = await picksUp()
      if (!id) return
      note(`they say to ${nameOf(id)}: ${words}`)
      goes(id, words)
      world.backend.speech = words
      await pro.speakOut(...words.split(' … ').slice(1).map(() => between(1_200, 4_500)))
    }
    /** They are in the middle of a sentence, and something else comes. */
    const breaks = async (what: string, does: () => void, isSent = true) => {
      const id = await picksUp()
      if (!id) return
      const words = sentence(false)
      note(`they say to ${nameOf(id)}: ${words} · and ${what}`)
      if (isSent) goes(id, words)
      world.backend.speech = words
      pro.press()
      await sleep(between(250, 900))
      does()
      isFresh = false
    }
    const steps: Array<[number, () => Promise<void>]> = [
      [28, () => says(sentence(false))], [16, () => says(sentence(true))],
      [8, () => breaks('press it', () => { pro.tile(pro.line!) })],
      [9, async () => { const next = one(AGENTS); await breaks(`press ${next}`, () => { pro.tile(ids.get(next)!) }); if (pro.line) { isFresh = pro.thinking === null; await listens(pro.line) } }],
      [4, () => breaks('swipe away', () => { pro.swipe(one(['light', 'decisions'])) })],
      [4, () => breaks('stroke up', () => { pro.strokeUp() }, false)],
      [1.5, async () => { await breaks('the cable is pulled', () => {}, false); await pro.lose(); await world.plug(); await until('Chief to be there', () => pro.hasLines || null, 60_000, 20) }],
      // Somebody beside the Pro: never as the first words behind a press.
      [16, async () => {
        if (!isOn() || isFresh) return
        const words = `Are you coming to lunch at ${++n}?`
        note(`somebody else: ${words}`)
        world.backend.speech = words
        await pro.speakOut()
      }],
      [9, () => press()],
      [9, async () => { const ms = between(500, roll() < 0.25 ? 23_000 : 6_000); note(`${ms} ms`); await sleep(ms) }],
      // It speaks, and they do not hear it out.
      [9, async () => {
        const id = await picksUp()
        if (!id || atWork.has(nameOf(id))) return
        pro.hold = true
        try {
          await says(sentence(false))
          await until('it to speak', () => pro.isSpeaking || pro.talk === null || null, 15_000, 5).catch(() => note('  (it does not)'))
          if (!pro.isSpeaking) return
          await sleep(between(100, 1_500))
          const speaks = nameOf(pro.line), next = roll() < 0.4 ? speaks : roll() < 0.5 ? one(AGENTS) : undefined
          note(next ? `they press ${next} while ${speaks} speaks` : `they hear ${speaks} out`)
          known.set(speaks, due.get(speaks)!.length)
          if (!next) return pro.finish()
          pro.tile(ids.get(next)!)
          isFresh = pro.thinking === null
        } finally { pro.hold = false; if (pro.isSpeaking) pro.finish() }
        if (pro.line) await listens(pro.line)
      }],
      [5, async () => {
        const name = one(AGENTS), id = ids.get(name)!
        if (atWork.has(name) || world.allGiven(id).length < due.get(name)!.length) return
        note(`· they type to ${name}, and it is at work`)
        atWork.set(name, await world.works(id))
        known.set(name, due.get(name)!.length)
      }],
      [9, async () => { const name = [...atWork.keys()][0]; if (!name) return; note(`· ${name} is done`); const end = atWork.get(name)!; atWork.delete(name); await end(`The work of ${name} is done, number ${++n}.`) }],
    ]
    const all = steps.reduce((sum, [weight]) => sum + weight, 0)
    const holds = () => {
      for (const [name, its] of due) {
        const got = world.allGiven(ids.get(name)!)
        if (got.some((text, i) => text !== its[i])) { amiss(`${name} got ${JSON.stringify(got.slice(-4))}, and was told ${JSON.stringify(its.slice(-4))}`); due.set(name, [...got]) }
      }
      if (pro.broken.length) amiss(`on the cable: ${pro.broken.splice(0).join(', ')}`)
      const chief = pro.heard.find(({ to }) => to === undefined)
      if (chief) { amiss(`Chief spoke on LIVE: ${chief.text}`); pro.heard.splice(pro.heard.indexOf(chief), 1) }
    }
    try {
      for (const name of AGENTS) ids.set(name, await world.agent(name))
      world.relay.whom = (heard) => (/lunch/.test(heard) ? 0.03 : 0.97)
      world.relay.throughs = reads
      await world.plug()
      await until('both to know lines', () => pro.hasLines || null, 60_000, 20)
      pro.setQuiet(true)
      await sleep(1_000)
      for (let step = 0; step < STEPS && wrong.length < 3; step++) {
        if (pro.screen !== 'live') pro.swipe('live')
        pro.isSlow = roll() < 0.5
        let at = roll() * all
        const [, does] = steps.find(([weight]) => (at -= weight) < 0) ?? steps[0]!
        await does()
        // Two presses on one tile are one below that.
        await sleep(400)
        holds()
      }
      // They leave it alone: all that was said gets there, the line is over, and what came of it was heard or is green.
      note('they leave it alone')
      for (const end of atWork.values()) await end('Done.')
      await until('the line to be over', () => pro.talk === null || null, 60_000, 50)
      await until('all of it to be there', () => AGENTS.every((name) => world.allGiven(ids.get(name)!).length >= due.get(name)!.length) || null, 90_000, 100).catch(() => {})
      await sleep(6_000)
      holds()
      for (const name of AGENTS) {
        const id = ids.get(name)!, its = due.get(name)!, last = its.at(-1)
        if (world.allGiven(id).length < its.length) amiss(`${name} never got ${JSON.stringify(its.slice(world.allGiven(id).length))}`)
        if (!last || (known.get(name) ?? 0) >= its.length || pro.heard.some(({ to, text }) => to === id && text.includes(last.replace(/[.?]$/, '')))) continue
        if (!pro.news.includes(id)) amiss(`what came of “${last}”, to ${name}, was not heard, and its key is not green`)
      }
      // Each green one says what it has, and is green no more.
      for (const name of AGENTS) for (let i = 0; i < 4 && pro.news.includes(ids.get(name)!); i++) {
        if (pro.line === ids.get(name)) { await sleep(500); continue }
        await press(name)
        await sleep(1_500)
        if (i === 3 && pro.news.includes(ids.get(name)!)) amiss(`${name} is green for good`)
      }
      console.log(`seed ${seed}: ${[...due.values()].flat().length} sentences on ${pro.talks.length} lines, ${pro.heard.length} answers heard, ${world.relay.judged.filter((text) => /lunch/.test(text)).length} times somebody else`)
    } catch (error) {
      console.log(`---- the walk\n${diary.slice(-30).join('\n')}\n---- why\n${world.why(14)}\n---- the Pro\n${JSON.stringify({ line: pro.line, news: pro.news, heard: pro.heard.slice(-4), talks: pro.talks.slice(-4), refused: pro.refused.slice(-6) }, null, 1)}`)
      throw error
    } finally { await world.close() }
    expect(wrong, `${wrong.length} wrong in this walk`).toEqual([])
  }, 1_500_000)
})
