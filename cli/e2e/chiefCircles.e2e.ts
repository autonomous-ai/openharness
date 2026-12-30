/**
 * A question that an earlier Chief had brought, as Harness is brought up to date with the Pro unplugged. "It goes in circles, stop it?" was brought of agents
 * that only waited: it is looked at anew, and taken back where none of the looks would still bring it. What Think opened itself stays, and so does what the
 * person put off. The build it comes from is `CHIEF_OLD_BUILD`, as in chiefEvening.e2e.ts; without it the update is one to the same build.
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { digest } from '../src/chief/shared/saw.js'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

it.skipIf(!REAL_CLAUDE)('an update takes back what was brought of one that only waited, and keeps what Think opened: that is on the light, and is answered once', async () => {
  const world = await ChiefWorld.start({ clock: true, ...(process.env.CHIEF_OLD_BUILD && { build: process.env.CHIEF_OLD_BUILD }) }), { pro } = world, story = new StoryMind()
  // No look brings anything of its own accord.
  world.relay.mind = story.mind
  try {
    const [counter, garden] = [await world.agent('counter'), await world.agent('garden')] as const
    await world.plug()
    await world.says(counter, 'Nothing for me yet. Waiting for noon.')
    const asks = 'The beds are dug. Roses or tulips, both would do.'
    await world.says(garden, asks)
    await sleep(4_000)
    await world.unplug()
    await world.daemon.stop()
    const t = new Date(Date.now()).toISOString()
    /** The number that what [agent] wrote last has in what Chief keeps of it. */
    const lastOf = (agent: string): number => world.files().find(({ path }) => path.includes('/events/') && path.includes(agent))!.text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as { n: number; from?: string }).findLast((one) => one.from === 'agent')!.n
    /** This computer, as its Chief signs what it writes down: what another one had numbered counts for nothing here. */
    const on = world.files().map(({ text }) => /"on":"([^"]+)"/.exec(text)?.[1]).find(Boolean)
    expect(on, 'what this computer signs with').toBeTruthy()
    const row = (n: number, agent: string, topic: string, question: string, options: string[], brought: string) => ({
      on, n: 900 + n, w: t, id: `d${90 + n}-zzz`, t, kind: 'other', agent, machine: '', message: lastOf(agent), ...(agent === garden && { saw: { at: t, text: digest(asks) } }), question, options, facts: [], spoken: question, topic, pick: 0, yes: 0, no: 1, why: 'It is yours.', by: 'an older one', brought,
    })
    for (const one of [row(1, counter, 'Counter', 'The counter tries the same thing again and again. Stop it?', ['Yes, stop it', 'No, let it try on'], 'circle'), row(2, garden, 'Beds', 'The beds are dug. Plant the roses?', ['Yes, the roses', 'No, the tulips'], 'think')]) {
      appendFileSync(join(world.folderOn(world.desk), 'decisions.jsonl'), `${JSON.stringify(one)}\n`)
    }
    if (process.env.E2E_BUNDLE_PATH) Object.assign(world.daemon['options'], { scriptPath: process.env.E2E_BUNDLE_PATH })
    await world.daemon.start()
    await world.reconnect()
    const how = (id: string) => world.decisions().find((d) => d.id === id)
    await until('the first to be taken back', () => how('d91-zzz')?.how ?? null, 120_000, 200).catch(() => { throw new Error(`it stands there still: ${JSON.stringify(world.decisions().map(({ id, how: is, brought }) => [id, is, brought]))}\n${world.why(12)}`) })
    expect(how('d91-zzz')).toMatchObject({ how: 'moved_on' })
    await sleep(5_000)
    expect(how('d92-zzz')?.how, 'what Think opened').toBeUndefined()
    await world.plug()
    await until('the list', () => pro.rows.length || null, 60_000, 50)
    expect(pro.rows.map(({ topic }) => topic)).toEqual(['Beds'])
    const since = pro.heard.length
    pro.pick(pro.rows[0]!.id)
    expect((await pro.says(since)).text).toContain('Plant the roses?')
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    // Its line is from before the update and does not say in which conversation it was asked: once they are asked again, and the next yes goes.
    const again = pro.heard.length
    world.tell('Yes.')
    expect((await pro.says(again)).text).toBe('The beds are dug. Plant the roses?')
    expect(world.allGiven(garden).filter((text) => text.includes('Yes, the roses')), 'sent on the first yes').toEqual([])
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    const from = pro.heard.length
    world.tell('Yes.')
    expect((await pro.says(from)).text).toMatch(SAYS_SENT)
    expect(await world.given(garden, 'Yes, the roses')).toContain('That is my answer to')
    await sleep(1_500)
    expect(world.allGiven(counter).filter((text) => /stop/i.test(text)), 'given to the one that only waited').toEqual([])
    expect(pro.broken).toEqual([])
  } finally { await world.close() }
}, 400_000)
