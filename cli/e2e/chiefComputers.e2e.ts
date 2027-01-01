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
import { said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { ChiefPro } from './harness/chiefPro.js'
import { asTapped, ChiefWorld, REAL_CLAUDE, type Desk } from './harness/chiefWorld.js'
import { sourcesCli, until } from './harness/daemon.js'

const BETA = 'The beta is ready. Should I open it tonight?', GUIDE = 'The guide is written. Should I publish it now?'
const RULE = 'every release waits for the lighthouse keeper'
/** Until when Chief is to be quiet, as the computer with that folder has it. */
const quietUntil = (folder: string): number => Date.parse((JSON.parse(readFileSync(join(folder, 'quiet.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { until: string }).until)

describe.skipIf(!REAL_CLAUDE)('One Chief on two computers', () => {
  // One after another: as a daemon starts or ends this process stands still for up to four seconds on a busy Mac, and the Pro
  // of another story takes nothing of what Chief says meanwhile.
  const story = (name: string, tell: (world: ChiefWorld, second: Desk, mind: StoryMind) => Promise<void>, options: { clock?: true } = {}) => it(name, async ({ onTestFailed }) => {
    const world = await ChiefWorld.start({ second: true, ...options })
    onTestFailed(() => {
      for (const [which, { daemon }] of [['first', world.desk], ['second', world.second!]] as const) console.log(`---- the ${which} computer's log\n${daemon.log().split('\n').filter((line) => /chief|share|talk|think|devices\]|lane/i.test(line)).slice(-60).join('\n')}`)
    })
    const mind = new StoryMind([
      { when: BETA, open: { question: 'Open the beta to the testers tonight?', options: ['Yes', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?' } },
      { when: GUIDE, open: { question: 'Publish the guide now?', options: ['Yes', 'Not yet'], spoken: 'The guide is written. Publish it now?' } },
    ], [{ when: /from now on/i, answer: (look) => [{ use: 'remember', input: { words: said(look) } }, 'Got it.'] }])
    world.relay.mind = mind.mind
    try { await tell(world, world.second!, mind) } catch (error) {
      // Its files go with the world.
      console.log(`---- what Chief did on the first\n${world.why(20)}\n---- and on the second\n${world.why(20, world.second!)}`)
      throw error
    } finally { await world.close() }
    expect(world.pro.broken, 'the contract on the cable').toEqual([])
  }, 300_000)

  /** The person's words to the Pro they sit at, and Chief's answer. */
  const heard = async (world: ChiefWorld, words: string, pro: ChiefPro = world.pro): Promise<string> => {
    const since = pro.heard.length
    world.tell(words, pro)
    return (await pro.says(since)).text
  }
  /** The person touches the light and says nothing, and hears what waits. */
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
    await world.goesOn(site, BETA, desk)
    await pro.light(1, 90_000)
    expect(await tapped(pro)).toBe('The beta is ready. Open it to the testers tonight?')
    await world.decides('Yes')
    await world.given(site, 'Yes', desk)
    await pro.light(0)
    await heard(world, `From now on ${RULE}.`)
    await until('the rule to be kept', () => holds(world, desk, RULE) || null, 20_000, 50)
    // One that waits as they leave.
    await world.goesOn(docs, GUIDE, second)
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
    expect(told).toContain('Open the beta to the testers tonight?')
    // They had asked for more than what that is: a bare yes has it put to them again.
    expect(await heard(world, 'Yes')).toBe('The guide is written. Publish it now?')
    await world.decides('Yes')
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

  story('two Pros, one list and one talk: a tap on the other takes the talk over where it stood, and what is decided or put off at one is off both at once', async (world, second) => {
    const { desk, pro } = world, other = await world.anotherPro()
    const [site, docs] = [await world.agent('site', desk), await world.agent('docs', second)]
    await Promise.all([world.plug(), world.plug({ desk: second, pro: other })])
    const rows = (one: ChiefPro) => one.rows.map(({ topic, agent }) => `${topic} · ${agent}`)
    await world.goesOn(site, BETA, desk)
    await pro.light(1, 90_000)
    await other.light(1, 1_000)
    await world.goesOn(docs, GUIDE, second)
    await pro.light(2, 90_000)
    await other.light(2, 1_000)
    expect(rows(other)).toEqual(rows(pro))
    expect(rows(pro)).toHaveLength(2)

    // At the first they pick both, and are asked the one. They walk over to the other, and say yes there.
    expect(await heard(world, 'What\'s waiting?')).toMatch(/^Two: .*\?$/)
    expect(await heard(world, 'All of them.')).toBe('The beta is ready. Open it to the testers tonight?')
    const walked = Date.now()
    other.touch()
    await until('the first to let the talk go', () => pro.talk ? null : pro.talks.at(-1)!.over, 5_000, 5)
    const freed = Date.now() - walked
    // Before they can say a word, that Chief has what was said at the first.
    await until('what the talk stood on to be there', () => world.files(second).some(({ path, text }) => path.endsWith('/talk.jsonl') && text.includes('Open it to the testers tonight?')) || null, 5_000, 5)
    console.log(`the first Pro let the talk go ${freed} ms after a tap on the other, and what it stood on was there after ${Date.now() - walked} ms`)
    expect([pro.talks.at(-1)!.over, pro.isListening, other.isListening]).toEqual(['elsewhere', false, true])
    const before = other.heard.length
    world.tell('Yes', other)
    // It is the same talk: that is sent, and it goes on with the one they had picked at the first, by itself.
    await until('the second they picked to come at the other', () => other.heard.slice(before).some(({ text }) => text.includes('The guide is written. Publish it now?')) || null, 45_000, 50)
    await world.given(site, 'Yes', desk)
    await Promise.all([pro.light(1, 2_000), other.light(1, 2_000)])
    expect([pro.greens, other.greens]).toEqual([0, 1])

    // Back at the first they tap that one, and put it off.
    const since = pro.heard.length
    pro.pick(pro.rows[0]!.id)
    expect((await pro.says(since)).text).toMatch(asTapped('The guide is written. Publish it now?'))
    await until('the other to let the talk go', () => other.talk ? null : other.talks.at(-1)!.over, 5_000, 5)
    await heard(world, 'Later')
    await Promise.all([pro.light(0, 2_000), other.light(0, 2_000)])
    expect(stand(world, desk)).toEqual(stand(world, second))
    expect(stand(world, desk).map((line) => line.split(' ')[1])).toEqual(['said', 'later'])
    await new Promise((done) => setTimeout(done, 3_000))
    expect([times(world, site, desk, 'Yes'), world.allGiven(docs, second).length]).toEqual([1, 0])
    expect(other.broken).toEqual([])
  })

  story('two Pros: Chief begins a talk on the one they touched last and on no other, wherever it thinks', async (world, second) => {
    const { desk, pro } = world, other = await world.anotherPro()
    const site = await world.agent('site', desk)
    // The Chief that thinks is the one whose Pro came last.
    await world.plug({ desk: second, pro: other })
    await other.light(0, 60_000)
    await world.plug()
    await pro.light(0, 60_000)
    other.swipe('decisions')
    const since = other.heard.length
    await world.goesOn(site, BETA, desk)
    expect((await other.says(since, 130_000, 'Chief to begin a talk')).answer).toBe(false)
    expect([pro.waiting, other.waiting]).toEqual([1, 1])
    // They say nothing, so it is over by itself, and what it was about stays in both lists.
    await until('the talk to be over', () => other.talk ? null : other.talks.at(-1)!.over, 60_000, 100)
    expect([pro.waiting, other.waiting, pro.talks.length, other.talks.length]).toEqual([1, 1, 0, 1])
    expect(other.broken).toEqual([])
  })

  // Quiet cuts what Chief says on every Pro of theirs at once, in the middle of a word, and nothing is said of it.
  story('quiet asked for at one computer cuts what Chief says at the other in the middle of a word, and neither begins anything until they take it back aloud', async (world, second, mind) => {
    const { desk, pro } = world, other = await world.anotherPro()
    const site = await world.agent('site', desk)
    await world.plug({ desk: second, pro: other })
    await other.light(0, 60_000)
    await world.plug()
    await pro.light(0, 60_000)
    // They sit there. On LIVE they would lead, and Chief begin nothing.
    other.swipe('decisions')
    // Held in the middle of what Chief says there: that Pro's speaker keeps the clip on until it is cut.
    other.hold = true
    await world.goesOn(site, BETA, desk)
    await until('Chief to speak at the other computer', () => other.isSpeaking || null, 130_000, 10)
    await new Promise((done) => setTimeout(done, 300))
    expect(other.isSpeaking, 'still speaking as they ask for it').toBe(true)
    const overs = other.dial.messages.filter(({ t }) => t === 'chief.over').length, at = Date.now()
    pro.setQuiet(true)
    await until('silence at the other computer', () => other.isSpeaking || other.talk ? null : true, 10_000, 10)
    const ms = Date.now() - at
    console.log(`quiet: from their word to a voice cut at the other computer, ${ms} ms`)
    expect(other.dial.messages.filter(({ t }) => t === 'chief.over').length, 'what it said was cut').toBe(overs + 1)
    other.hold = false
    const heard = [pro.heard.length, other.heard.length]
    await world.goesOn(site, GUIDE, desk)
    await new Promise((done) => setTimeout(done, 60_000))
    expect([pro.heard.length, other.heard.length]).toEqual(heard)
    expect(ms).toBeLessThan(2_000)
    // Taken back aloud, at the one they speak to: it is over at both, and what waited is brought up.
    mind.hears.push({ when: /talk again/i, answer: ['Speaking up again.'] })
    world.relay.says = (system, told) => !/^over: /m.test(system) ? undefined : /They say now: "You can talk again/.test(told) ? 'over' : 'still'
    pro.tap()
    world.tell('You can talk again.')
    expect((await pro.says(heard[0]!, 30_000)).text).toMatch(/^Speaking up again\./)
    for (const at of [desk, second]) await until('the end of quiet at each computer', () => quietUntil(world.folderOn(at)) <= Date.now() || null, 10_000, 50)
    await until('what waited', () => pro.heard.slice(heard[0]!).some(({ text }) => /\?$/.test(text)) || null, 120_000, 100)
    expect(other.broken).toEqual([])
  })

  story('two Pros: what came of an order is on the glass at once, and is told once, at the one they touched last, ten minutes after they tapped a talk shut', async (world, second, mind) => {
    const { desk, pro } = world, other = await world.anotherPro()
    const shop = await world.agent('shop', desk)
    await world.plug({ desk: second, pro: other })
    await other.light(0, 60_000)
    await world.plug()
    await pro.light(0, 60_000)
    mind.comes.push({ when: 'use the new photo', done: 'yes', said: 'the new photo is there' })
    expect(await heard(world, 'Tell Shop to use the new photo.')).toMatch(SAYS_SENT)
    await world.given(shop, 'use the new photo', desk)
    // They tap that talk shut, and go to the other computer.
    pro.tapsShut()
    other.swipe('decisions')
    const told = () => [pro, other].map((one) => one.heard.filter(({ answer }) => !answer).map(({ text }) => text))
    /** So much later by the clock, which moves no timer: they unlock the computer they sit at, and Chief looks whether it may begin. */
    const later = async (ms: number) => {
      world.later(ms)
      // A computer whose clock moved on opens its cables anew.
      await new Promise((done) => setTimeout(done, 3_000))
      await world.lock(false, second)
      await new Promise((done) => setTimeout(done, 5_000))
    }
    other.swipe('live')
    // Nothing is lost for one who looks: the agent's tile has its words on both.
    await until('its words to be on both', () => [pro, other].every((one) => one.dial.messages.some((m) => m.t === 'summary' && m.agentId === shop && String(m.text).trim())) || null, 30_000, 100)
    other.swipe('light')
    await until('Chief there to have the news', () => world.why(40, second).includes('they tapped the last talk shut') || null, 60_000, 250)
    for (const minutes of [5, 4]) await later(minutes * 60_000)
    expect(told(), 'nine minutes after they tapped it shut').toEqual([[], []])
    await later(61_000)
    await until('the news', () => told().flat().length || null, 60_000, 100)
    // They were there and heard it: said to an empty room it would come once more as they are back.
    world.tell('Thanks.', other)
    // Once that talk is over by itself Chief may begin again, and does not, at neither.
    await until('the talk to be over', () => other.talk ? null : other.talks.at(-1)!.over, 90_000, 100)
    await later(11 * 60_000)
    expect(told()).toEqual([[], [expect.stringContaining('the new photo is there')]])
    expect(other.broken).toEqual([])
  }, { clock: true })

  story('a computer that was off is given all of it when it is back, and serves the Pro alone once the first is off', async (world, second) => {
    const { desk, pro } = world
    const [site, docs] = [await world.agent('site', desk), await world.agent('docs', second)]
    await second.daemon.stop()
    await world.plug()
    await world.goesOn(site, BETA, desk)
    await pro.light(1, 90_000)
    await tapped(pro)
    await world.decides('Yes')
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
    await world.goesOn(docs, GUIDE, second)
    await pro.light(1, 90_000)
    expect(await tapped(pro)).toBe('The guide is written. Publish it now?')
    expect(world.relay.of('look').filter(({ text }) => text.includes(GUIDE)).some(({ text }) => text.includes(RULE)), 'a look here that knows their rule').toBe(true)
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

  // "Stop!" behind a delete had come to the agent as it was through with it: a busy one takes words only as its turn ends (2027-01-02).
  story('an agent that they stop by its name is interrupted at its work, on either computer, and has the words behind it; a question of its own stays open', async (world, second) => {
    const { desk } = world, [site, bar, docs] = [await world.agent('site', desk), await world.agent('bar', desk), await world.agent('docs', second)]
    const pressed = ({ daemon }: Desk): number => { const file = join(daemon.root, 'interrupts'); return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').length : 0 }
    await world.plug()
    for (const [agent, at] of [[site, desk], [docs, second]] as const) {
      at.window.send('message', { agentId: agent, content: '!slow 600000' })
      await world.given(agent, '!slow', at)
    }
    desk.window.send('message', { agentId: bar, content: '!ask' })
    await desk.window.waitFor((f) => f.type === 'commander_question' && f.agentId === bar, 45_000, 'its question')
    for (const [agent, name, at] of [[site, 'Site', desk], [docs, 'Docs', second]] as const) {
      expect(await heard(world, `Stop ${name}.`)).toMatch(new RegExp(`\\b${name} has stopped\\.$`, 'i'))
      expect(pressed(at)).toBe(1)
      await world.given(agent, 'Please stop what you are doing.', at)
      expect(times(world, agent, at, 'Please stop')).toBe(1)
    }
    expect(await heard(world, 'Stop Bar.')).not.toMatch(/stopped/)
    await new Promise((done) => setTimeout(done, 3_000))
    expect([pressed(desk), times(world, bar, desk, 'Please stop')]).toEqual([1, 0])
  })
})
