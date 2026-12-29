/**
 * Chief's first day (devices/harness-pro/docs/chief.md, "Learning"): what the person decided at the keyboard before there was
 * a Chief is found, once, in what the real daemon's own search index has of their agents. The model is a fake one here: what
 * the real one makes of real words is not shown.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prompt } from '../src/chief/brain/prompts.js'
import { StoryMind } from './harness/chiefMind.js'
import type { Look } from './harness/chiefRelay.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const ASK = prompt('past-ask'), WHICH = prompt('past-which')
const QUESTION = 'Which settings page is built?'

describe.skipIf(!REAL_CLAUDE)('Chief\'s first day', () => {
  let world: ChiefWorld, site: string
  const asked = (what: string): Look[] => world.relay.looks.filter(({ request }) => request.system === what)
  const steps = (): string => world.files().filter(({ path }) => /\/steps\//.test(path)).map(({ text }) => text).join('')
  const thinks = (): number => world.log.split('the Chief of this computer thinks').length - 1

  beforeAll(async () => {
    world = await ChiefWorld.start()
    const story = new StoryMind()
    world.relay.mind = (look) => look.request.system === ASK ? [JSON.stringify({ routine: false, question: QUESTION, options: ['One page', 'Three tabs'], facts: ['Tabs read quicker on a phone'], spoken: 'One page, or three tabs?', kind: 'design' })]
      : look.request.system === WHICH ? [JSON.stringify({ call: /owner answered:\n\| one page/i.test(look.asked) ? 0 : null, reason: 'people print it' })]
        : story.mind(look)
    site = await world.agent('site')
  }, 180_000)
  afterAll(async () => { await world?.close() })

  it('is not begun without them: Chief knows a call they made by typing before it was there, and asks nothing about it', async () => {
    const { window } = world.desk
    await world.says(site, 'I made two versions: one page with everything on it, and three tabs. Which one should I build?')
    await window.turn(site, 'One page, because people print it')
    // Another agent's answer to a question, and an end that leaves nothing to settle.
    await world.says(site, 'The page is there. Should the print button be green or grey?')
    await window.turn(site, '[m1234567 from Lead · Claude Code · Desk] Grey, as the others are')
    await world.says(site, 'The report is written, 12 pages. Anything else?')
    await window.turn(site, 'No, thank you')

    // Only now does Chief start, for the first time.
    await world.plug()
    const found = await until('the call they made before', () => world.decisions().find(({ imported }) => imported) ?? null, 150_000, 250)
    expect(found).toMatchObject({ how: 'typed', agent: site, kind: 'design', question: QUESTION, options: ['One page', 'Three tabs'], call: 0, words: 'One page, because people print it', reason: 'people print it', pick: -1 })
    expect(found.id).toMatch(/^p[0-9a-f]{10}$/)
    await until('the end of it', () => world.log.includes('past: looked back, 1 answers looked at, 1 kept') || null, 30_000, 250)
    expect(world.decisions()).toHaveLength(1)

    // The question was written by one who had not seen the answer, and nothing else was asked about.
    expect(asked(ASK)).toHaveLength(1)
    expect(asked(ASK)[0]!.asked).toContain('| I made two versions: one page with everything on it, and three tabs.')
    expect(asked(ASK)[0]!.asked).not.toMatch(/print|grey|Anything else/i)
    expect(asked(WHICH)).toHaveLength(1)
    // The person sees one line of it on the page, and nothing on the Pro.
    expect(steps()).toContain('Looked back: 1 call you made before')
    expect(world.pro.waiting).toBe(0)
    expect(world.log).not.toMatch(/two versions|people print/)
  }, 300_000)

  it('is once: Chief starts again, and asks nothing of it', async () => {
    const [{ chief: [before] }, had] = [world.chiefPids(), thinks()]
    process.kill(before!, 'SIGKILL')
    await until('Chief again, and that it thinks', () => thinks() > had || null, 90_000, 250)
    // Longer than the quiet that it would wait for.
    await new Promise((done) => setTimeout(done, 10_000))
    expect([asked(ASK).length, asked(WHICH).length]).toEqual([1, 1])
    expect(world.decisions()).toHaveLength(1)
  }, 150_000)
})
