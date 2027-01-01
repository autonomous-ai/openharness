/**
 * Chief's first day (devices/harness-pro/docs/decision-model.md, "How it builds itself"): what the person decided at the keyboard before there was a Chief
 * is found, once, in the sessions that lie on their computer: the devices process reads the files as the engine wrote them, and Chief reads what was
 * decided. The model is a fake one here: what the real one makes of real words is not shown.
 */
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { prompt } from '../src/chief/brain/prompts.js'
import { StoryMind } from './harness/chiefMind.js'
import type { Look } from './harness/chiefRelay.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const ASK = prompt('past-ask'), SPEAKS = prompt('past-speaks'), ANSWERS = prompt('past-answers')
const QUESTION = 'Which settings page is built?'

/** The model of [world] reads what they typed: [its] answer settles which page is built, where it begins with "Neither" in a way of their own, and any other nothing. What it was asked for one word is kept in [words]. */
function reads(world: ChiefWorld, its: RegExp, words: string[]): void {
  const story = new StoryMind()
  world.relay.mind = (look) => {
    const { system } = look.request, now = look.asked.split('The person now wrote:\n')[1] ?? ''
    if (system === ASK) return [JSON.stringify({ question: QUESTION, options: ['One page', 'Three tabs'], agent: 0, facts: ['Tabs read quicker on a phone'], kind: 'design' })]
    // The last that it told, which is the one they answer here.
    if (system === SPEAKS) return [JSON.stringify({ message: look.asked.split('\nThe agent, ').length - (look.asked.startsWith('The agent, ') ? 0 : 1), part: '', does: its.test(now) ? 'changes' : 'nothing' })]
    return system === ANSWERS ? [JSON.stringify({ settles: 'They say which.', answer: now.startsWith('| Neither') ? 'own' : '1' })] : story.mind(look)
  }
  world.relay.says = (system, told) => {
    const step = (['past-who', 'think-proposes'] as const).find((name) => prompt(name) === system)
    if (step) words.push(`${step}: ${told}`)
    return step && { 'past-who': 'person', 'think-proposes': '0' }[step]
  }
}

describe.skipIf(!REAL_CLAUDE)('Chief\'s first day', () => {
  let world: ChiefWorld, site: string
  const asked = (): Look[] => world.relay.looks.filter(({ request }) => request.system === ASK)
  /** What was asked for one word, of whose words and what they settle. */
  const words: string[] = []
  const steps = (): string => world.files().filter(({ path }) => /\/steps\//.test(path)).map(({ text }) => text).join('')
  const thinks = (): number => world.log.split('the Chief of this computer thinks').length - 1

  beforeAll(async () => {
    world = await ChiefWorld.start()
    reads(world, /One page, because|Neither, leave it out/, words)
    site = await world.agent('site')
  }, 180_000)
  afterAll(async () => { await world?.close() })

  it('is not begun without them: Chief knows a call they made by typing before it was there, and asks nothing about it', async () => {
    const { window } = world.desk
    onTestFailed(() => { console.log(world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-15).join('\n')) })
    await world.says(site, 'I made two versions: one page with everything on it, and three tabs. Which one should I build?')
    await window.turn(site, 'One page, because people print it')
    await world.says(site, 'The panel for the clock is drawn, as a page and as tabs. Which one goes in?')
    await window.turn(site, 'Neither, leave it out')
    // Another agent's answer to a question, and an end that leaves nothing to settle.
    await world.says(site, 'The page is there. Should the print button be green or grey?')
    await window.turn(site, '[m1234567 from Lead · Claude Code · Desk] Grey, as the others are')
    await world.says(site, 'The report is written, 12 pages. Anything else?')
    await window.turn(site, 'No, thank you')

    // Only now does Chief start, for the first time.
    await world.plug()
    const found = await until('the call they made before', () => world.decisions().find(({ imported, call }) => imported && call !== null) ?? null, 150_000, 250)
    expect(found).toMatchObject({ how: 'typed', kind: 'design', question: QUESTION, options: ['One page', 'Three tabs'], call: 0, words: 'One page, because people print it', pick: -1 })
    expect(found.id).toMatch(/^t\d+-[0-9a-f]{10}$/)
    // With what tells the agent of this story what to say.
    await until('the end of it', () => /past: looked back, 6 answers looked at, 2 kept, 1 settles nothing, 3 /.test(world.log) || null, 30_000, 250)
    expect(world.decisions()).toHaveLength(2)
    // And the one that took none of the options, in their words.
    expect(world.decisions().find(({ call }) => call === null)).toMatchObject({ how: 'typed', imported: true, question: QUESTION, options: ['One page', 'Three tabs'], words: 'Neither, leave it out' })

    // The questions were written by one who had not seen the answer, the newest first, and another agent's words were not asked about at all.
    expect(asked()).toHaveLength(2)
    expect(asked()[0]!.asked).toContain('| The panel for the clock is drawn')
    expect(asked()[0]!.asked).not.toMatch(/leave it out/)
    expect(asked()[1]!.asked).toContain('| I made two versions: one page with everything on it, and three tabs.')
    expect(asked()[1]!.asked).not.toMatch(/print|grey|Anything else/i)
    expect(words.filter((told) => told.startsWith('past-who'))).toHaveLength(3)
    expect(words.join('\n')).not.toMatch(/as the others are/)
    // The person sees one line of it on the page, and nothing on the Pro.
    expect(steps()).toContain('Looked back: 2 calls you made before')
    expect(world.pro.waiting).toBe(0)
    expect(world.log).not.toMatch(/two versions|people print|leave it out/)
  }, 300_000)

  it('is once: Chief starts again, and asks nothing of it', async () => {
    const [{ chief: [pid] }, had, before] = [world.chiefPids(), thinks(), { words: words.length }]
    process.kill(pid!, 'SIGKILL')
    await until('Chief again, and that it thinks', () => thinks() > had || null, 90_000, 250)
    // Longer than the quiet that it would wait for.
    await new Promise((done) => setTimeout(done, 10_000))
    expect([asked().length, words.length]).toEqual([2, before.words])
    expect(world.decisions()).toHaveLength(2)
  }, 150_000)
})

describe.skipIf(!REAL_CLAUDE)('Chief\'s first day, with two computers', () => {
  it('has what they decided on the other one as well, each read once', async () => {
    const world = await ChiefWorld.start({ second: true }), second = world.second!, words: string[] = []
    try {
      reads(world, /One page|Three tabs/, words)
      const [site, docs] = [await world.agent('site', world.desk), await world.agent('docs', second)]
      await world.says(site, 'I made two versions of the settings. Which one should I build?', world.desk)
      await world.desk.window.turn(site, 'One page, as people print it')
      await world.says(docs, 'I drew two versions of the guide. Which one should I write?', second)
      await second.window.turn(docs, 'Three tabs, it is long')
      await world.plug()
      const found = await until('a call from each', () => { const all = world.decisions().filter(({ imported }) => imported); return all.length === 2 ? all : null }, 150_000, 250)
      expect(found.map((one) => one.words).sort()).toEqual(['One page, as people print it', 'Three tabs, it is long'])
      expect(new Set(found.map(({ machine }) => machine)).size).toBe(2)
      await until('the end of it', () => /past: looked back, \d+ answers looked at, 2 kept/.test(world.log) || null, 30_000, 250)
      // Which goes first hangs on whether the other computer is within reach as Chief begins. Where it is, the newest of both does (past.spec.ts).
      const which = world.relay.looks.filter(({ request }) => request.system === ANSWERS)
      expect(which.map(({ asked }) => /The person now wrote:\n\| (\w+)/.exec(asked)?.[1]).sort()).toEqual(['One', 'Three'])
    } catch (error) {
      console.log([world.desk, second].map(({ daemon }) => daemon.log().split('\n').filter((line) => /\[chief\]|past|notice/.test(line)).slice(-20).join('\n')).join('\n----\n'))
      throw error
    } finally { await world.close() }
  }, 300_000)
})
