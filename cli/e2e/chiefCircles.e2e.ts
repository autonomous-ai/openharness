/**
 * A question that an earlier Chief had brought, as Harness is brought up to date with the Pro unplugged. "It goes in circles, stop it?" was brought of agents
 * that only waited: it is looked at anew, and taken back where none of the looks would still bring it. What Think opened itself stays, and so does what the
 * person put off. The build it comes from is `CHIEF_OLD_BUILD`, as in chiefEvening.e2e.ts; without it the update is one to the same build.
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFailed } from 'vitest'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { sawOf } from '../src/chief/shared/saw.js'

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
    /** What [agent] wrote last, as Chief keeps it. */
    const lastOf = (agent: string): { n: number; at: string; text: string } => world.files().find(({ path }) => path.includes('/events/') && path.includes(agent))!.text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as { n: number; at: string; text: string; from?: string }).findLast((one) => one.from === 'agent')!
    /** This computer, as its Chief signs what it writes down: what another one had numbered counts for nothing here. */
    const on = world.files().map(({ text }) => /"on":"([^"]+)"/.exec(text)?.[1]).find(Boolean)
    expect(on, 'what this computer signs with').toBeTruthy()
    const row = (n: number, agent: string, topic: string, question: string, options: string[], brought: string) => ({
      on, n: 900 + n, w: t, id: `d${90 + n}-zzz`, t, kind: 'other', agent, machine: '', message: lastOf(agent).n, saw: sawOf(lastOf(agent)), question, options, facts: [], spoken: question, topic, pick: 0, yes: 0, no: 1, why: 'It is yours.', by: 'an older one', brought,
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
    // The line to them broke since that was first put to them, and a bare yes may be to anything: it is asked once more.
    if (!SAYS_SENT.test((await pro.says(from)).text)) {
      await until('it to listen', () => pro.isListening || null, 10_000, 20)
      const again = pro.heard.length
      world.tell('Yes.')
      expect((await pro.says(again)).text).toMatch(SAYS_SENT)
    }
    expect(await world.given(garden, 'Yes, the roses')).toContain('That is my answer to')
    await sleep(1_500)
    expect(world.allGiven(counter).filter((text) => /stop/i.test(text)), 'given to the one that only waited').toEqual([])
    expect(pro.broken).toEqual([])
  } finally { await world.close() }
}, 400_000)

// Of a question that was open as the update came nothing says which one of its agent's it is: it is asked once more, and then goes. What the owner has on the light in the
// evening they answer in the morning, on another build.
it.skipIf(!REAL_CLAUDE || !process.env.CHIEF_OLD_BUILD)('what waited as the update came is answered after it: three questions, by a yes, a no and words of their own', async () => {
  const world = await ChiefWorld.start({ build: process.env.CHIEF_OLD_BUILD! }), { pro } = world, story = new StoryMind()
  onTestFailed(() => { console.log(`---- heard\n${pro.heard.map(({ text }) => text).join('\n')}\n---- decisions\n${JSON.stringify(world.decisions(), null, 1)}\n---- why\n${world.why(20)}`) })
  world.relay.mind = story.mind
  try {
    const all = [['Bed', 'Yes.', /^Yes, /], ['Shelf', 'No, leave it.', /^No, /], ['Gate', 'Yes, but only the front of it.', /only the front/]] as const, ids = new Map<string, string>()
    for (const [thing] of all) {
      story.brings.push({ when: `The ${thing.toLowerCase()} is ready`, open: { kind: 'other', topic: thing, question: `Paint the ${thing.toLowerCase()} today?`, options: ['Yes, paint it', 'No, leave it'], spoken: `The ${thing.toLowerCase()} is ready. Paint it today?` } })
      ids.set(thing, await world.agent(thing.toLowerCase()))
    }
    await world.plug()
    pro.setQuiet(true)
    for (const [thing] of all) await world.goesOn(ids.get(thing)!, `The ${thing.toLowerCase()} is ready. Should I paint it today?`)
    await pro.light(3, 60_000)
    await world.unplug()
    await world.daemon.stop()
    if (process.env.E2E_BUNDLE_PATH) Object.assign(world.daemon['options'], { scriptPath: process.env.E2E_BUNDLE_PATH })
    await world.daemon.start()
    await world.reconnect()
    await world.plug()
    await pro.light(3, 60_000)
    for (const [thing, words, is] of all) {
      // By its agent: the build before gave them names of its own.
      const row = pro.rows.find(({ agent }) => agent === thing.toLowerCase())!, before = world.allGiven(ids.get(thing)!).length
      let since = pro.heard.length
      pro.pick(row.id)
      expect((await pro.says(since)).text).toContain('Paint it today?')
      const said: string[] = []
      // Asked once more, they say it once more.
      for (let n = 0; n < 2; n++) {
        await until('it to listen', () => pro.isListening || null, 15_000, 20)
        since = pro.heard.length
        world.tell(words)
        said.push((await pro.says(since)).text)
        if (SAYS_SENT.test(said.at(-1)!)) break
      }
      console.log(`${thing}: “${words}” → ${said.map((one) => `“${one}”`).join(' ')}`)
      await until(`${thing} to have it`, () => world.allGiven(ids.get(thing)!).length > before || null, 15_000, 50)
      expect(world.allGiven(ids.get(thing)!).slice(before)).toEqual([expect.stringMatching(is)])
      pro.hangUp()
      await sleep(600)
    }
    await pro.light(0)
    expect(pro.broken).toEqual([])
  } finally { await world.close() }
}, 300_000)
