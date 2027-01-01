/**
 * An evening's update. The build that runs on somebody's computer is replaced by this one while the Pro is unplugged: what waits, what they
 * settled and what they put off is as it was, what the agents ask in the night is known, and the morning begins with it.
 *
 * `CHIEF_OLD_BUILD=<its cli.js>` names the build it comes from (`BUNDLE_OUT_DIR=<folder> node build-bundle.mjs --test-home` at its commit),
 * and `E2E_BUNDLE_PATH` the one it goes to, else this checkout. Run before a build goes on a person's own computer.
 */
import { expect, it } from 'vitest'
import { asked, said, SAYS_LATER, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { asTapped, ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const OLD = process.env.CHIEF_OLD_BUILD
const HOUR = 60 * 60_000

it.skipIf(!REAL_CLAUDE || !OLD)('an update with the Pro unplugged: what was settled stays so, what is asked in the night waits in the morning, and an answer goes once', async () => {
  const world = await ChiefWorld.start({ clock: true, build: OLD }), { pro } = world, story = new StoryMind()
  const brings = (topic: string, says: string) => story.brings.push({ when: says, open: { kind: 'other', topic, question: `${topic}: do it?`, options: ['Yes, do it', 'Not yet'], spoken: `${says} Do it?` } })
  const hears = async (act: () => unknown): Promise<string> => { const since = pro.heard.length; act(); return (await pro.says(since)).text }
  world.relay.mind = story.mind
  story.hears.push({ when: /^yes/i, answer: (look) => [{ use: 'decide', input: { decision: asked(look), option: 'Yes, do it', words: said(look) } }] })
  try {
    // The evening, on the old build: one settled by voice, one put off, one that waits.
    const agents = [await world.agent('site'), await world.agent('shop'), await world.agent('docs')] as const
    await world.plug()
    for (const [i, topic, says] of [[0, 'Gate', 'The gate is painted.'], [1, 'Lamp', 'The lamp is mended.'], [2, 'Flag', 'The flag is sewn.']] as const) {
      brings(topic, says)
      await world.goesOn(agents[i], `${says} Should I go on?`)
      await until(`${topic} to wait`, () => pro.rows.some((row) => row.topic === topic) || null, 60_000, 50)
      if (i === 2) continue
      expect(await hears(() => pro.pick(pro.rows.find((row) => row.topic === topic)!.id))).toMatch(asTapped(`${topic}: Do it?`))
      expect(await hears(() => world.tell(i ? 'Later.' : 'Yes.'))).toMatch(i ? SAYS_LATER : SAYS_SENT)
      pro.hangUp()
    }
    await world.given(agents[0], 'Yes, do it')
    await world.unplug()

    // The update four hours later, and nobody is there. What was put off is back by then, as it had said.
    world.later(4 * HOUR)
    await world.daemon.stop()
    Object.assign(world.daemon['options'], { scriptPath: process.env.E2E_BUNDLE_PATH })
    await world.daemon.start()
    await world.reconnect()
    brings('Poster', 'The poster is drawn.')
    await world.goesOn(agents[0], 'The poster is drawn. Should I go on?')
    await until('Chief to have read it, with no Pro', () => world.decisions().some((d) => d.question.startsWith('Poster') && !d.how) || null, 60_000, 100)
    expect(world.decisions().map(({ topic, how }) => [topic, how])).toEqual([['Gate', 'said'], ['Lamp', undefined], ['Flag', undefined], ['Poster', undefined]])

    // The morning.
    world.later(9 * HOUR)
    world.desk.window.send('message', { agentId: agents[2], content: 'Good morning.' })
    await world.given(agents[2], 'Good morning')
    let since = pro.heard.length
    const plugged = Date.now()
    await world.plug()
    const first = await pro.says(since, 40_000, 'Chief to say good morning')
    console.log(`the first words ${((first.began - plugged) / 1_000).toFixed(1)} s after the plug: ${first.text}`)
    // The time of the one they had put off has come: its question is brought by itself, before the rest is told of.
    expect(first.text).toMatch(/three things need you, the lamp first|^The lamp is mended\. Do it\?$|(?: asks about .+| still need your attention)\.$/)
    expect(first.text, 'the one they settled').not.toMatch(/gate/i)
    await until('the list', () => pro.rows.length >= 3 || null, 20_000, 50)
    expect(pro.rows.map(({ topic }) => topic).sort()).toEqual(['Flag', 'Lamp', 'Poster'])
    since = pro.heard.length
    // They have just read its topic: a touched row asks the question alone.
    expect(await hears(() => pro.pick(pro.rows.find((row) => row.topic === 'Poster')!.id))).toMatch(asTapped('Poster: Do it?'))
    expect(await hears(() => world.tell('Yes.'))).toMatch(SAYS_SENT)
    await world.given(agents[0], 'The poster is drawn.')
    await new Promise((done) => setTimeout(done, 3_000))
    expect(world.allGiven(agents[0]).filter((text) => text.includes('That is my answer to'))).toHaveLength(2)
    expect(pro.broken, 'the contract on the cable').toEqual([])
  } catch (error) {
    console.log(`---- decisions ${JSON.stringify(world.decisions().map(({ id, topic, how, until: due, sent, message }) => ({ id, topic, how, until: due, sent, message })))}\n---- heard ${pro.heard.map(({ text }) => text).join(' | ')}\nrows ${JSON.stringify(pro.rows)}\nrefused ${JSON.stringify(pro.refused)}\n---- why\n${world.why(12)}\n---- log\n${world.log.split('\n').filter((line) => /chief|devices/.test(line)).slice(-40).join('\n')}`)
    throw error
  } finally { await world.close() }
}, 400_000)
