/**
 * What Chief is told of an agent before anything of it reaches the person (devices/harness-pro/docs/chief.md): who writes to it, and what
 * it wrote while it works on for hours. The world of chief.e2e.ts, one of its own for each story. An hour here is a moment: the
 * computer's clock is moved on.
 */
import { describe, expect, it } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import type { Look } from './harness/chiefRelay.js'
import { ChiefWorld, isMine, ONE_BY_ONE, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const MINUTE = 60_000

describe.skipIf(!REAL_CLAUDE)('What Chief is told of an agent', () => {
  const story = (name: string, tell: (world: ChiefWorld, mind: StoryMind) => Promise<void>) => (ONE_BY_ONE ? it.skipIf(!isMine()) : it.concurrent)(name, async () => {
    const world = await ChiefWorld.start({ clock: true }), mind = new StoryMind()
    world.relay.mind = mind.mind
    try { await tell(world, mind) } catch (error) {
      console.log(`---- heard ${world.pro.heard.map(({ text }) => text).join(' | ')}\nrows ${JSON.stringify(world.pro.rows)}\n---- why\n${world.why()}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\]|chief: |\[inject\]/.test(line)).slice(-30).join('\n')}`)
      throw error
    } finally { await world.close() }
    expect(world.pro.broken, 'the contract on the cable').toEqual([])
  }, 300_000)
  /** The looks at whether a message with these words is the person's. */
  const looksAt = ({ relay }: ChiefWorld, words: string): Look[] => relay.of('look').filter(({ asked }) => asked.includes('The message to judge is') && asked.includes(words))

  // One that had heard from nobody but other agents for seven hours wrote "Please run the count as well": it was brought to the person.
  story('says that only others have written to it for hours, and who did last; and no more once the person did', async (it, mind) => {
    const shop = await it.agent('shop'), docs = await it.agent('docs')
    await it.plug()
    const isOthers = ({ asked }: Look) => /^The person last wrote to it 3 h ago\. Since then it hears from other agents, last from shop-\w+\.$/m.test(asked)
    mind.brings.push({ when: 'run the count as well', open: { kind: 'other', question: 'Run the count as well?', options: ['Yes, run it', 'No, skip it'], spoken: 'The list is in order. Run the count as well?' } })
    // A model that goes by it: what one of the others is asked is theirs.
    it.relay.mind = (look) => look.session === 'look' && isOthers(look) ? [JSON.stringify({ asks: 'whether the count runs too', if_silent: 'Nothing.', bring: false, why: 'It speaks to shop.' })] : mind.mind(look)
    await it.desk.window.turn(docs, 'Put the list in order.')
    it.later(3 * 60 * MINUTE)
    await it.sends(shop, docs, 'Is the list in order now?')
    await it.writes(docs, 'The list is in order. Please run the count as well?')
    const first = await until('it to be looked at', () => looksAt(it, 'run the count as well')[0] ?? null, 60_000, 50)
    expect(isOthers(first), first.asked).toBe(true)
    await sleep(5_000)
    expect(it.pro.waiting).toBe(0)
    // The person comes back to it: "you" is them again.
    await it.desk.window.turn(docs, 'And now?')
    await it.writes(docs, 'All is in order. Should I run the count as well, for the new ones?')
    await it.pro.light(1)
    expect(looksAt(it, 'for the new ones').some(isOthers), 'said of them still').toBe(false)
  })

  // Eight agents wrote for over five hours without a stop, and the page still told what had been so before.
  story('tells what one wrote that works on for long, ten minutes after, with no look at it; and at its end all of it is looked at', async (it, mind) => {
    const docs = await it.agent('docs'), wrote = 'Half of the photos are moved.'
    await it.plug()
    mind.writes.push({ when: wrote, project: 'Archive', text: 'Half of the photos are in the archive', en: 'Half of the photos are in the archive.' })
    mind.brings.push({ when: 'All of them are moved', open: { kind: 'delete', question: 'Delete the old photos?', options: ['Yes, delete them', 'No, keep them'], spoken: 'All the photos are moved. Delete the old ones?' } })
    const told = () => it.relay.of('think').filter(({ asked }) => asked.includes(wrote)).length
    const ends = await it.works(docs)
    // No engine has written a sentence a hundredth of a second after its turn began.
    await sleep(1_000)
    await it.writes(docs, `${wrote} I go on with the rest.`)
    // What is news is told within a second, where none was told for half a minute.
    await sleep(8_000)
    expect(told(), 'told while it had only begun').toBe(0)
    it.later(11 * MINUTE)
    await it.writes(docs, 'Now the ones of last summer.')
    await until('it to be told', () => told() || null, 60_000, 50)
    expect(looksAt(it, wrote).map(({ asked }) => asked), 'looked at while it works').toEqual([])
    await until('it to be on the page', () => it.relay.of('look').some(({ asked, request }) => JSON.stringify(request.system ?? '').includes('{\\"en\\":') && asked.includes('Half of the photos')) || null, 60_000, 50)
    await sleep(2_000)
    const since = it.pro.heard.length
    it.tell('How is everything going?')
    expect((await it.pro.says(since)).text).toContain('alf of the photos are in the archive')
    it.pro.hangUp()
    await ends('All of them are moved. Should I delete the old ones?')
    await it.pro.light(1)
    await sleep(6_000)
    const last = looksAt(it, 'All of them are moved').map(({ asked }) => asked)
    expect(last.some((asked) => asked.includes(wrote) && asked.includes('Now the ones of last summer.')), `all that it wrote since it began: ${last.join('\n')}`).toBe(true)
  })
})
