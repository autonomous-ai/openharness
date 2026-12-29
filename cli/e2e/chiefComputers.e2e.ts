/**
 * One Chief for one person, on every computer of theirs (devices/harness-pro/docs/chief.md): two computers with the real
 * daemon, devices process and Chief on each, paired as an account's are, and a Pro that is plugged into either. The same
 * world as chief.e2e.ts, one of its own for each story.
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { said, StoryMind } from './harness/chiefMind.js'
import type { ChiefPro } from './harness/chiefPro.js'
import { ChiefWorld, REAL_CLAUDE, type Desk } from './harness/chiefWorld.js'
import { sourcesCli, until } from './harness/daemon.js'

const BETA = 'The beta is ready. Should I open it tonight?', GUIDE = 'The guide is written. Should I publish it now?'
const RULE = 'every release waits for the lighthouse keeper'

describe.skipIf(!REAL_CLAUDE)('One Chief on two computers', () => {
  const story = (name: string, tell: (world: ChiefWorld, second: Desk, mind: StoryMind) => Promise<void>, ms = 300_000) => it.concurrent(name, async ({ onTestFailed }) => {
    const world = await ChiefWorld.start({ second: true })
    onTestFailed(() => {
      for (const [which, { daemon }] of [['first', world.desk], ['second', world.second!]] as const) console.log(`---- the ${which} computer's log\n${daemon.log().split('\n').filter((line) => /chief|share|talk|think|devices\]|lane/i.test(line)).slice(-60).join('\n')}`)
    })
    const mind = new StoryMind([
      { when: BETA, open: { question: 'Open the beta to everyone tonight?', options: ['Yes', 'Keep it closed'], spoken: 'The beta is ready. Open it to everyone tonight?' } },
      { when: GUIDE, open: { question: 'Publish the guide now?', options: ['Yes', 'Not yet'], spoken: 'The guide is written. Publish it now?' } },
    ], [{ when: /from now on/i, answer: (look) => [{ use: 'remember', input: { words: said(look) } }, 'Got it.'] }])
    world.relay.mind = mind.mind
    try { await tell(world, world.second!, mind) } finally { await world.close() }
    expect(world.pro.broken, 'the contract on the cable').toEqual([])
  }, ms)

  /** The person's words to the Pro they sit at, and Chief's answer. */
  const heard = async (world: ChiefWorld, words: string, pro: ChiefPro = world.pro): Promise<string> => {
    const since = pro.heard.length
    world.tell(words, pro)
    return (await pro.says(since)).text
  }
  /** The person touches the light, and hears what waits. */
  const tapped = async (pro: ChiefPro): Promise<string> => {
    const since = pro.heard.length
    pro.tap()
    return (await pro.says(since)).text
  }
  /** How often the agent was given words of theirs that hold [words]. */
  const times = (world: ChiefWorld, agent: string, desk: Desk, words: string): number => world.allGiven(agent, desk).filter((text) => text.includes(words)).length
  /** The decisions on [desk]: which, and how each stands. */
  const stand = (world: ChiefWorld, desk: Desk): string[] => world.decisions(desk).map(({ id, how, words }) => `${id} ${how ?? 'open'} ${words ?? ''}`.trim()).sort()
  /** Whether anything Chief keeps on [desk] holds [words]. */
  const holds = (world: ChiefWorld, desk: Desk, words: string): boolean => existsSync(join(desk.daemon.dataDir, 'chief')) && world.files(desk).some(({ text }) => text.includes(words))
  const readies = (desk: Desk): number => desk.daemon.log().split('\n').filter((line) => /\[chief\].* ready · /.test(line)).length
  const harness = async (desk: Desk, ...args: string[]): Promise<string> =>
    (await promisify(execFile)(process.execPath, [...process.env.E2E_BUNDLE_PATH ? [process.env.E2E_BUNDLE_PATH] : sourcesCli(), ...args], { env: { ...desk.daemon.env, TMUX_PANE: '' }, encoding: 'utf8' })).stdout.trim()

  story('the Pro goes to the other computer: Chief there knows what waits, what they decided, their rule and the talk, and answers for an agent on either', async (world, second) => {
    const { desk, pro } = world
    const [site, docs] = [await world.agent('site', desk), await world.agent('docs', second)]
    await world.plug()
    await world.says(site, BETA, desk)
    await pro.light(1, 90_000)
    expect(await tapped(pro)).toBe('The beta is ready. Open it to everyone tonight?')
    await heard(world, 'Yes')
    await world.given(site, 'Yes', desk)
    await pro.light(0)
    await heard(world, `From now on ${RULE}.`)
    await until('the rule to be kept', () => holds(world, desk, RULE) || null, 20_000, 50)
    // One that waits as they leave.
    await world.says(docs, GUIDE, second)
    await pro.light(1, 90_000)
    const had = stand(world, desk)
    expect(had).toHaveLength(2)

    await world.unplug()
    const left = Date.now()
    await world.plug({ desk: second })
    await pro.light(1, 60_000)
    const took = Date.now() - left
    console.log(`the light on the other computer was right ${took} ms after the Pro was plugged in`)
    expect(stand(world, second)).toEqual(had)
    expect(readFileSync(join(world.folderOn(second), 'rules.md'), 'utf8')).toContain(RULE)
    expect(await tapped(pro)).toBe('The guide is written. Publish it now?')
    const asked = world.relay.of('talk').length
    await heard(world, 'What was that about again, and what did I say before?')
    const told = world.relay.of('talk').slice(asked).map(({ text }) => text).join('\n')
    expect(told).toContain(RULE)
    expect(told).toContain('Open the beta to everyone tonight?')
    world.tell('Yes')
    await world.given(docs, 'Yes', second)
    await pro.light(0)

    // Back at the first: nothing is brought again, and what was decided at the other is decided here.
    await world.unplug()
    await world.plug()
    await pro.light(0, 60_000)
    await until('both to know the same', () => stand(world, desk).join() === stand(world, second).join() || null, 20_000, 100)
    expect(stand(world, desk).map((line) => line.split(' ')[1])).toEqual(['said', 'said'])
    await new Promise((done) => setTimeout(done, 5_000))
    expect([pro.waiting, times(world, site, desk, 'Yes'), times(world, docs, second, 'Yes')]).toEqual([0, 1, 1])
  })

  story('two Pros at once: both show what waits, an answer given to both in the same moment goes once, and both know it', async (world, second) => {
    const { desk, pro } = world, other = await world.anotherPro()
    const site = await world.agent('site', desk)
    await Promise.all([world.plug(), world.plug({ desk: second, pro: other })])
    await world.says(site, BETA, desk)
    await Promise.all([pro.light(1, 90_000), other.light(1, 90_000)])
    expect(await Promise.all([tapped(pro), tapped(other)])).toEqual(Array(2).fill('The beta is ready. Open it to everyone tonight?'))
    const since = [pro.heard.length, other.heard.length]
    world.tell('Yes')
    other.speak()
    const answers = (await Promise.all([pro.says(since[0]), other.says(since[1])])).map(({ text }) => text)
    // One of the two says that it went, or goes as the agent finishes.
    expect(answers.map((text) => /other computer/i.test(text)).sort()).toEqual([false, true])
    await Promise.all([pro.light(0), other.light(0)])
    expect(pro.greens + other.greens).toBe(1)
    // One at a time from here: what is answered at one is off the other within a second.
    await world.says(site, GUIDE, desk)
    await Promise.all([pro.light(1, 90_000), other.light(1, 90_000)])
    expect(await tapped(other)).toBe('The guide is written. Publish it now?')
    world.tell('Not yet', other)
    await world.given(site, 'Not yet', desk)
    const at = Date.now()
    await Promise.all([pro.light(0, 10_000), other.light(0, 10_000)])
    console.log(`the first Pro's light followed ${Date.now() - at} ms after the agent had it`)
    await new Promise((done) => setTimeout(done, 5_000))
    expect([times(world, site, desk, 'Yes'), times(world, site, desk, 'Not yet')]).toEqual([1, 1])
    expect(stand(world, desk)).toEqual(stand(world, second))
  })

  story('a computer that was off is given all of it when it is back, and serves the Pro alone once the first is off', async (world, second) => {
    const { desk, pro } = world
    const [site, docs] = [await world.agent('site', desk), await world.agent('docs', second)]
    await second.daemon.stop()
    await world.plug()
    await world.says(site, BETA, desk)
    await pro.light(1, 90_000)
    await tapped(pro)
    await heard(world, 'Yes')
    await world.given(site, 'Yes', desk)
    await pro.light(0)
    await heard(world, `From now on ${RULE}.`)
    await until('the rule to be kept', () => holds(world, desk, RULE) || null, 20_000, 50)
    await second.daemon.start()
    await world.reconnect(second)
    await until('the second computer to have it all', () => holds(world, second, RULE) && stand(world, second).join() === stand(world, desk).join() || null, 90_000, 200)
    await world.unplug()
    await desk.daemon.stop()
    await world.plug({ desk: second })
    await pro.light(0, 60_000)
    expect(await heard(world, 'What needs me?')).toMatch(/^Nothing/)
    await world.says(docs, GUIDE, second)
    await pro.light(1, 90_000)
    expect(await tapped(pro)).toBe('The guide is written. Publish it now?')
    expect(world.relay.of('look').at(-1)!.text).toContain(RULE)
    expect(times(world, site, desk, 'Yes')).toBe(1)
  })

  story('what the person has it forget is gone on both when the command says so, and on one that was off as soon as it is back', async (world, second) => {
    const rule = 'every release waits for the lighthouse keeper', other = 'the harbour lights stay blue'
    const pro = await world.anotherPro()
    await Promise.all([world.plug(), world.plug({ desk: second, pro })])
    await heard(world, `From now on ${rule}.`)
    await heard(world, `From now on ${other}.`, pro)
    expect([holds(world, world.desk, rule), holds(world, second, other)]).toEqual([true, true])
    const before = [world.desk, second].map(readies)

    expect(await harness(world.desk, 'chief', 'forget')).toBe('Chief has forgotten everything.')
    for (const desk of [world.desk, second]) for (const words of [rule, other]) expect(holds(world, desk, words)).toBe(false)
    await until('both to start over', () => [world.desk, second].every((desk, i) => readies(desk) > before[i]) || null, 60_000, 250)

    // It learns again, and the second computer is off when the person says it.
    await until('the second one\'s light', () => pro.waiting === 0 || null, 30_000, 50)
    await heard(world, `From now on ${other}.`, pro)
    expect(holds(world, second, other)).toBe(true)
    await world.unplug(pro)
    await second.daemon.stop()
    expect(await harness(world.desk, 'chief', 'forget')).toBe('Chief has forgotten everything here. machine-b is told when it is back.')
    expect(holds(world, second, other)).toBe(true)
    // It has no Pro when it is back: the computer with one tells it.
    await second.daemon.start()
    await until('the second one to have forgotten', () => !holds(world, second, other) || null, 60_000, 100)
    // Its files say nothing but that.
    const book = JSON.parse(readFileSync(join(world.folderOn(second), 'book.json'), 'utf8')) as { forgot: { w: string } }
    expect(book.forgot.w).toBe((JSON.parse(readFileSync(join(world.folder, 'book.json'), 'utf8')) as typeof book).forgot.w)
  })
})
