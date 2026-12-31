/**
 * A walk through LIVE that nobody wrote down: four agents, and a person who records notes with pauses in them, sends them by the same key, by another one or by leaving, throws one away,
 * plays what is green or stops it in the middle, types at the keyboard and pulls the cable, while the agents answer when it suits them. What was lost or sent to the wrong one on
 * the owner's own desk came each time of an order of things no story had. The same few rules hold after each step: every agent has the notes that went to it, whole, once and in
 * order, and nothing else; nobody speaks but the one whose green key was pressed; no microphone is open but on the key that records; what came of a note was heard, or its key is
 * green; and the first of the black keys is the one they last had to do with.
 *
 * `CHIEF_SEED=1,2,3` and `CHIEF_STEPS=100` walk other ways, one after another. The world is that of chief.e2e.ts.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { random } from '../src/testing/seeded.js'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const SEEDS = process.env.CHIEF_SEED?.split(',').map(Number) ?? [11]
const STEPS = Number(process.env.CHIEF_STEPS ?? 40)
const AGENTS = ['site', 'shop', 'docs', 'radio']
const COLOURS = ['blue', 'red', 'green', 'white'], VERBS = ['Paint', 'Move', 'Count', 'Oil']

describe.skipIf(!REAL_CLAUDE)('LIVE on a walk', () => {
  it.each(SEEDS)(`gives each agent the notes that went to it and nothing else, in ${STEPS} steps that nobody wrote down: seed %i`, async (seed) => {
    const roll = random(seed), one = <T>(all: readonly T[]): T => all[Math.floor(roll() * all.length)]!, between = (from: number, to: number): number => Math.round(from + roll() * (to - from))
    const world = await ChiefWorld.start(), { pro } = world, diary: string[] = [], wrong: string[] = [], from = Date.now()
    const ids = new Map<string, string>(), nameOf = (id: string | null): string => [...ids].find(([, one]) => one === id)?.[0] ?? 'nobody'
    /** What each is to have, in this order; how much of it was there as they last heard it, stopped it or typed; who is at work until they are let go; and whom they last had to do with. */
    const due = new Map<string, string[]>(AGENTS.map((name) => [name, []])), known = new Map<string, number>(), atWork = new Map<string, (text: string) => Promise<void>>()
    let n = 0, last: string | undefined, played = 0
    const note = (line: string) => { diary.push(`${((Date.now() - from) / 1_000).toFixed(1).padStart(6)} ${line}`) }
    const amiss = (what: string) => { note(`!! ${what}`); wrong.push(`${what}\n    ${diary.slice(-Number(process.env.CHIEF_DIARY ?? 12)).join('\n    ')}\n    why:\n    ${world.why(8).replace(/\n/g, '\n    ')}`) }
    const isAtRest = (): boolean => !pro.records && !pro.plays && !pro.waitsFor && !pro.isListening
    const press = async (id: string): Promise<void> => { await sleep(450); pro.tile(id) }

    /** They press a green key, and hear it out, or stop it by its own key or by another one, which they go on with. */
    const plays = async (id: string, isWhole: boolean): Promise<void> => {
      const name = nameOf(id), since = pro.heard.length
      played++
      note(`they press ${name}, which is green${isWhole ? '' : ', and do not hear it out'}`)
      pro.hold = !isWhole
      try {
        await press(id)
        if (isWhole) {
          const { to } = await pro.says(since, 20_000)
          if (to !== id) amiss(`${nameOf(to ?? null)} spoke, and ${name} was pressed`)
        } else {
          await until('it to play', () => pro.plays === id || null, 20_000, 5)
          await sleep(between(100, 1_500))
          await press(id)
        }
        known.set(name, due.get(name)!.length)
        last = name
        await until('its key to be black', () => !pro.news.includes(id) || atWork.has(name) || null, 5_000, 10).catch(() => note('  (it is green again)'))
      } finally { pro.hold = false }
      if (!isAtRest()) amiss(`${name} was heard, and a key is at something`)
    }
    /** Its key records: a green one is heard first. */
    const records = async (id: string): Promise<void> => {
      await sleep(450)
      // What came of a note before may turn it green in this very moment.
      for (let i = 0; i < 5 && pro.news.includes(id); i++) { await plays(id, true); await sleep(450) }
      pro.tile(id)
      if (pro.records !== id || !pro.isListening) amiss(`${nameOf(id)} was pressed, and does not record`)
    }
    const sentence = (): string => {
      const parts = Math.floor(roll() * 3)
      return `${one(VERBS)} boat ${++n}${parts > 0 ? ' …' : ''} ${one(COLOURS)}${parts > 1 ? ', … and number it' : ''}.`
    }
    const says = async (words: string): Promise<void> => {
      world.tell(words)
      for (const _ of words.split(' … ').slice(1)) { await sleep(between(1_000, 9_000)); pro.speak() }
      await sleep(between(250, 900))
    }
    /** A note to [name], ended by [ends]. Behind another key that one records, and its own note follows. */
    const notes = async (name: string, ends: 'same' | 'other' | 'swipe' | 'up' | 'time'): Promise<void> => {
      const words = sentence(), id = ids.get(name)!
      if (!pro.records) await records(id)
      note(`they say to ${name}: ${words} · ${ends}`)
      await says(words)
      if (ends !== 'up') { due.get(name)!.push(words.replaceAll(' … ', ' ')); last = name }
      if (ends === 'same') await press(id)
      else if (ends === 'swipe') pro.swipe(one(['light', 'decisions']))
      else if (ends === 'up') pro.strokeUp()
      else if (ends === 'time') await until('it to go by itself', () => pro.records === null || null, 24_000, 20)
      else {
        const next = one(AGENTS.filter((other) => other !== name)), its = ids.get(next)!
        await sleep(450)
        if (pro.news.includes(its)) return await plays(its, true)
        pro.tile(its)
        if (pro.records !== its) amiss(`${next} was pressed in the middle of a note to ${name}, and does not record`)
        return await notes(next, 'same')
      }
      if (!isAtRest()) amiss(`the note to ${name} is over, and a key is at something`)
    }
    const steps: Array<[number, () => Promise<void>]> = [
      [34, () => notes(one(AGENTS), 'same')], [14, () => notes(one(AGENTS), 'other')], [6, () => notes(one(AGENTS), 'swipe')], [6, () => notes(one(AGENTS), 'up')], [2, () => notes(one(AGENTS), 'time')],
      [22, async () => { const green = AGENTS.filter((name) => pro.news.includes(ids.get(name)!)); if (green.length) await plays(ids.get(one(green))!, roll() < 0.6) }],
      [2, async () => {
        const id = ids.get(one(AGENTS))!
        await records(id)
        note('the cable is pulled in a note')
        const words = sentence(), name = nameOf(id)
        await says(words)
        await pro.lose()
        // What was made out goes, with its end marked as missing.
        due.get(name)!.push(words.replaceAll(' … ', ' ').replace(/\.$/, '…'))
        last = name
        await world.plug()
        await until('Chief to be there', () => pro.hasLines || null, 60_000, 20)
      }],
      [9, async () => { const ms = between(500, 6_000); note(`${ms} ms`); await sleep(ms) }],
      [6, async () => {
        const name = one(AGENTS), id = ids.get(name)!
        if (atWork.has(name) || world.allGiven(id).length < due.get(name)!.length) return
        // Nobody goes from the Pro to the keyboard in less.
        await sleep(1_200)
        note(`· they type to ${name}, and it is at work`)
        atWork.set(name, await world.works(id))
        known.set(name, due.get(name)!.length)
        last = name
      }],
      [9, async () => { const name = [...atWork.keys()][0]; if (!name) return; note(`· ${name} is done`); const end = atWork.get(name)!; atWork.delete(name); await end(`The work of ${name} is done, number ${++n}.`) }],
    ]
    const all = steps.reduce((sum, [weight]) => sum + weight, 0)
    const holds = async (): Promise<void> => {
      for (const [name, its] of due) {
        const got = world.allGiven(ids.get(name)!)
        if (got.some((text, i) => text !== its[i])) { amiss(`${name} got ${JSON.stringify(got.slice(-4))}, and was told ${JSON.stringify(its.slice(-4))}`); due.set(name, [...got]) }
      }
      if (pro.broken.length) amiss(`on the cable: ${pro.broken.splice(0).join(', ')}`)
      const chief = pro.heard.find(({ to }) => to === undefined)
      if (chief) { amiss(`Chief spoke on LIVE: ${chief.text}`); pro.heard.splice(pro.heard.indexOf(chief), 1) }
      // They last had to do with it: it is the first of the black ones, or green.
      if (last) await until('that key to be first', () => { const id = ids.get(last!)!; return pro.news.includes(id) || pro.order[pro.news.length] === id || null }, 4_000, 20).catch(() => { amiss(`${last} is what they last had to do with, and the keys are ${pro.order.map(nameOf).join(', ')}, ${pro.news.length} green`); last = undefined })
    }
    try {
      world.relay.mind = new StoryMind().mind
      for (const name of AGENTS) ids.set(name, await world.agent(name))
      await world.plug()
      await until('both to know voice notes', () => pro.hasLines || null, 60_000, 20)
      pro.setQuiet(true)
      await sleep(1_000)
      for (let step = 0; step < STEPS && wrong.length < 3; step++) {
        if (pro.screen !== 'live') pro.swipe('live')
        let at = roll() * all
        const [, does] = steps.find(([weight]) => (at -= weight) < 0) ?? steps[0]!, since = pro.heard.length, before = played
        await does()
        if (pro.heard.length - since > played - before) amiss(`${pro.heard.length - since} spoke, and ${played - before} green keys were pressed`)
        await holds()
      }
      // They leave it alone: all that was said gets there, and what came of it was heard or is green.
      note('they leave it alone')
      for (const end of atWork.values()) await end('Done.')
      atWork.clear()
      await until('all of it to be there', () => AGENTS.every((name) => world.allGiven(ids.get(name)!).length >= due.get(name)!.length) || null, 90_000, 100).catch(() => {})
      const heard = pro.heard.length
      await sleep(6_000)
      if (pro.heard.length > heard) amiss('somebody spoke, and nobody pressed a key')
      await holds()
      for (const name of AGENTS) {
        const id = ids.get(name)!, its = due.get(name)!, words = its.at(-1)
        if (world.allGiven(id).length < its.length) amiss(`${name} never got ${JSON.stringify(its.slice(world.allGiven(id).length))}`)
        if (!words || (known.get(name) ?? 0) >= its.length || pro.heard.some(({ to, text }) => to === id && text.includes(words.replace(/[.?]$/, '')))) continue
        if (!pro.news.includes(id)) amiss(`what came of “${words}”, to ${name}, was not heard, and its key is not green`)
      }
      // Each green one says what it has, and is green no more.
      if (pro.screen !== 'live') pro.swipe('live')
      for (const name of AGENTS) for (let i = 0; i < 4 && pro.news.includes(ids.get(name)!); i++) {
        await plays(ids.get(name)!, true)
        await sleep(1_500)
        if (i === 3 && pro.news.includes(ids.get(name)!)) amiss(`${name} is green for good`)
      }
      console.log(`seed ${seed}: ${[...due.values()].flat().length} notes, ${pro.heard.length} answers heard`)
    } catch (error) {
      console.log(`---- the walk\n${diary.slice(-30).join('\n')}\n---- why\n${world.why(14)}\n---- the Pro\n${JSON.stringify({ records: pro.records, waits: pro.waitsFor, plays: pro.plays, news: pro.news, heard: pro.heard.slice(-4), refused: pro.refused.slice(-6) }, null, 1)}`)
      throw error
    } finally { await world.close() }
    expect(wrong, `${wrong.length} wrong in this walk`).toEqual([])
  }, 1_500_000)
})
