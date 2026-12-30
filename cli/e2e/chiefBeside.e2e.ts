/**
 * Two people in one office, each with their own computer, account, agents and Pro. What one Chief says aloud, and what its person says to it,
 * is in the other's open microphone too: each Chief has to do what its own person says, and nothing else (2026-12-29).
 * What was said and heard is written down (`CHIEF_BESIDE=<file>`). The world of chief.e2e.ts, twice.
 */
import { appendFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { StoryMind, type Brings } from './harness/chiefMind.js'
import { ChiefWorld, isMine, ONE_BY_ONE, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

/** How much lower the other one is than who sits there, and what Kim and Noa answer: 12 dB is about three metres against less than one. At the
 *  next desk, 6 dB lower, no loudness tells a "Yes." from Noa's own: what tells is that Kim's Chief had just asked something. Each has heard the
 *  other's Chief there before. Until then they answer each other once, and where both ask at the same moment a "Yes." is one for both. */
const APART: Array<[string, number, string, string]> = [['a few metres apart', 0.25, 'Yes, print it.', 'Not yet.'], ['at the next desk', 0.5, 'Yes.', 'Yes, send it.']]
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** [passed]: so much of what its Chief has said went across to the other desk already. */
interface Side { name: string; world: ChiefWorld; agent: string; own: Set<string>; open: Brings['open']; asks: string; passed: number }

const POSTER = { asks: 'The poster is ready. Should I print it?', open: { kind: 'ship' as const, topic: 'Poster', question: 'Print the poster?', options: ['Yes, print it', 'Not yet'], spoken: 'The poster is ready. Print it?' } }
const LABEL = { asks: 'The label is done. Should I send it?', open: { kind: 'ship' as const, topic: 'Label', question: 'Send the label?', options: ['Yes, send it', 'Not yet'], spoken: 'The label is done. Send it to the shop?' } }

describe.skipIf(!REAL_CLAUDE)('Two Chiefs in one office', () => {
  const story = (name: string, gain: number, kims: string, noas: string): void => (ONE_BY_ONE ? it.skipIf(!isMine()) : it)(`${name}, each does what its own person says, and both are quiet once these are`, async () => {
    const lines: string[] = [], began = Date.now()
    const note = (line: string): void => { lines.push(`${((Date.now() - began) / 1_000).toFixed(1).padStart(6)} ${line}`); if (process.env.CHIEF_BESIDE) appendFileSync(process.env.CHIEF_BESIDE, `${lines.at(-1)}\n`) }
    const sides = await Promise.all(([['Kim', 'site', POSTER], ['Noa', 'shop', LABEL]] as const).map(async ([name, agent, { asks, open }]): Promise<Side> => {
      const world = await ChiefWorld.start(), mind = new StoryMind([{ when: asks, open }], [{ when: /going/i, answer: ['It still runs, and nothing is wrong.'] }, { when: /./, answer: ['It is all as it was.'] }]), own = new Set<string>()
      world.backend.speechStream = { wordMs: 40, finalMs: 200 }
      world.relay.mind = mind.mind
      // The model tells their own words from what others say beside them.
      world.relay.whom = (heard) => { const is = own.has(heard) ? 0.95 : 0.15; note(`  ${name}'s model is asked whose “${heard}” is: ${is}`); return is }
      const id = await world.agent(agent)
      await world.plug()
      return { name, world, agent: id, own, open, asks, passed: 0 }
    }))
    let isOver = false, isAlone = false
    /** What is said there: by a Chief of [from], or by its person, it is in the other's microphone where that is open. */
    const beside = (from: Side, words: string): void => {
      const other = sides.find((side) => side !== from)!, { pro } = other.world
      if (isAlone || !pro.isListening || pro.speaking || pro.thinking !== null) return
      note(`  ${other.name}'s Pro hears it`)
      other.world.tell(words, pro, gain)
    }
    const says = (side: Side, words: string): void => {
      side.own.add(words)
      note(`${side.name}: “${words}”`)
      side.world.tell(words)
      beside(side, words)
    }
    const table = sides.map(async (side) => {
      while (!isOver) {
        if (side.world.pro.heard.length > side.passed) { const { text } = side.world.pro.heard[side.passed]!; note(`${side.name}'s Chief: “${text}”`); beside(side, text); side.passed++ }
        await sleep(20)
      }
    })
    try {
      const [kim, noa] = sides as [Side, Side], given = (side: Side): string[] => side.world.allGiven(side.agent)
      const listens = async (side: Side): Promise<void> => { await until(`${side.name}'s Chief to listen`, () => side.world.pro.isListening || null, 20_000, 20) }
      for (const side of sides) { await side.world.says(side.agent, side.asks); await side.world.pro.light(1) }
      /** They tap the light and say nothing: their Chief brings what waits. */
      const isAsked = async (side: Side): Promise<void> => {
        const since = side.world.pro.heard.length
        side.world.pro.tap()
        // Who taps after it has not heard it: it would be taken for their own first words.
        await until(`${side.name}'s question`, () => side.world.pro.heard.slice(since, side.passed).some(({ text }) => text.includes(side.open.spoken)) || null, 20_000, 20)
        await listens(side)
      }
      // Each has spoken with their own Chief before, with the other out of the room: how loud they are is known.
      isAlone = true
      for (const side of sides) for (const words of ['How is it going?', side === sides[0] ? 'Is anything new?' : 'What is going on?']) {
        if (!side.world.pro.isListening) side.world.pro.touch()
        await listens(side)
        const since = side.world.pro.heard.length
        says(side, words)
        await side.world.pro.says(since, 20_000)
      }
      if (gain > APART[0]![1]) for (const side of sides) {
        await listens(side)
        side.world.tell('Your message is on its way.', side.world.pro, gain)
        await until(`${side.name}'s Chief to have heard the other`, () => (side.world.pro.isListening && side.world.pro.thinking === null) || null, 20_000, 20)
      }
      for (const side of sides) await until('their talk to be over', () => { if (side.world.pro.isListening) side.world.pro.hangUp(); return side.world.pro.talk === null || null }, 20_000, 50)
      isAlone = false
      await isAsked(noa)
      await isAsked(kim)
      // That question is in Noa's microphone too, and nothing tells yet that it is another Chief's.
      await sleep(3_000)
      await listens(kim)
      await listens(noa)
      /** They answer their Chief, with the agent's name where it asks for that (chief.md, rule 20), and once more where it asks them again: it may have heard the other desk's question since its own. */
      const answers = async (side: Side, words: string): Promise<void> => {
        for (let asked = '', name: string | undefined; ;) {
          // A touch while the light thinks about what the other desk said shuts the microphone, and one while Chief speaks cuts it off.
          await until(`${side.name}'s Chief to be done`, () => (side.world.pro.thinking === null && !side.world.pro.speaking) || null, 20_000, 10)
          const since = side.world.pro.heard.length
          if (!side.world.pro.isListening) side.world.pro.touch()
          await listens(side)
          says(side, name ?? (asked.startsWith('Do you mean') ? 'Yes.' : words))
          asked = (await side.world.pro.says(since, 20_000)).text
          name = /To confirm, say “([^”]+)”$/.exec(asked)?.[1]
          if (!name && !asked.endsWith('?')) return
          // What comes with the last word of that is Chief's own voice, heard back.
          if (name) await sleep(1_000)
        }
      }
      // Kim answers. That, and what Kim's Chief says to it, are in Noa's microphone, whose own question is open.
      await answers(kim, kims)
      await kim.world.given(kim.agent, 'Yes, print it')
      await sleep(4_000)
      note(`Noa's agent was given ${JSON.stringify(given(noa))}`)
      expect(given(noa), 'nobody told Noa\'s agent anything').toEqual([])
      await answers(noa, noas)
      const noasOption = noa.open.options[noas === 'Not yet.' ? 1 : 0]!
      await noa.world.given(noa.agent, noasOption)
      for (const [side, words] of [[kim, 'Is anything new?'], [noa, 'What is going on?'], [kim, 'Thanks.']] as const) {
        await sleep(2_500)
        if (!side.world.pro.isListening && side.world.pro.thinking === null) side.world.pro.touch()
        await listens(side)
        says(side, words)
      }
      await sleep(4_000)
      // They go for a coffee: nobody says a word any more.
      const left = Date.now(), said = sides.map(({ world }) => world.pro.heard.length)
      note('both are silent')
      await until('both talks to be over', () => sides.every(({ world }) => world.pro.talk === null) || null, 90_000, 50)
      const more = sides.reduce((sum, { world }, i) => sum + world.pro.heard.length - said[i]!, 0)
      note(`both talks are over ${((Date.now() - left) / 1_000).toFixed(0)} s later, and the Chiefs said ${more} more things to each other`)
      expect(given(kim).map((text) => text.split('\n')[0])).toEqual([expect.stringContaining('Yes, print it')])
      expect(given(noa).map((text) => text.split('\n')[0])).toEqual([expect.stringContaining(noasOption)])
      expect(more, 'said to each other').toBeLessThanOrEqual(1)
      expect(sides.flatMap(({ world }) => world.pro.broken), 'the contract on the cable').toEqual([])
    } catch (error) {
      console.log(`${lines.join('\n')}\n${sides.map(({ name, world }) => `---- ${name}: why\n${world.why()}`).join('\n')}`)
      throw error
    } finally {
      isOver = true
      await Promise.all([...table, ...sides.map(({ world }) => world.close())])
    }
  }, 300_000)
  for (const one of APART) story(...one)
})
