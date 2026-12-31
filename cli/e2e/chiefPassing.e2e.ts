/**
 * What an agent tells in passing, between two calls of its turn (devices/harness-pro/docs/chief.md), which a Chief of before knew nothing of. The
 * update comes in the middle of such a turn: from then on each of these is known, once, and in its place; nothing that was known is told again or
 * lost; and who asks about one of them is answered from it. `CHIEF_OLD_BUILD` is the build it comes from, as in chiefEvening.e2e.ts.
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const OLD = process.env.CHIEF_OLD_BUILD
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

it.skipIf(!REAL_CLAUDE || !OLD)('what an agent tells between two calls is known once and in its place, over an update in the middle of its turn', async () => {
  const world = await ChiefWorld.start({ build: OLD }), { pro } = world, story = new StoryMind([], [{ when: /water/i, answer: ['It runs again.'] }])
  world.relay.mind = story.mind
  /** What Chief keeps of an agent's conversation, oldest first. */
  const kept = (agent: string): Array<{ n: number; from: string; text: string }> => {
    const text = world.files().find(({ path }) => path.includes('/events/') && path.endsWith(`${agent}.jsonl`))?.text ?? ''
    return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as { n: number; from: string; text: string }).filter(({ text: said }) => said !== undefined)
  }
  const texts = (agent: string): string[] => kept(agent).map(({ text }) => text)
  const passes = (gate: string, words: string): void => appendFileSync(join(world.daemon.root, `${gate}.steps`), `${words}\n`)
  try {
    const site = await world.agent('site'), shop = await world.agent('shop')
    await world.plug()
    pro.setQuiet(true)
    // The old build: a turn that is over, and one that goes on.
    let ends = await world.works(site), gate = `says-${world['words']}`
    passes(gate, 'The drain is open.')
    await sleep(1_000)
    await ends('The sink is mended.')
    await world.says(shop, 'Four orders came in.')
    ends = await world.works(site)
    gate = `says-${world['words']}`
    for (const words of ['The tap drips less.', 'The pipe is cut.']) { passes(gate, words); await sleep(700) }
    await until('the old Chief to have read that far', () => texts(site).filter((text) => /step 2/.test(text)).length > 0 || null, 60_000, 200)
    const before = kept(site), others = texts(shop)
    expect(texts(site)).toContain('The sink is mended.')

    await world.daemon.stop()
    Object.assign(world.daemon['options'], { scriptPath: process.env.E2E_BUNDLE_PATH })
    await world.daemon.start()
    await world.reconnect()
    for (const words of ['The new pipe is in place.', 'The water runs again.', 'The floor is dry.']) { passes(gate, words); await sleep(700) }
    await ends('The tap is new. All of it works.')
    await until('it to have read the end', () => texts(site).includes('The tap is new. All of it works.') || null, 60_000, 200)
    await world.says(site, 'I went home.')
    await until('it to have read the next turn', () => texts(site).includes('I went home.') || null, 60_000, 200)
    await sleep(3_000)

    const all = kept(site), said = all.map(({ text }) => text)
    console.log(said.map((text, i) => `${all[i]!.n} ${all[i]!.from}: ${text.replace(/\n/g, ' / ').slice(0, 90)}`).join('\n'))
    expect(all.slice(0, before.length), 'what was known stands as it was').toEqual(before)
    // One that it said in passing may come now: the build of before kept none of those.
    expect(texts(shop).slice(0, others.length), 'nothing of the other is lost').toEqual(others)
    expect(texts(shop).slice(others.length).filter((text) => others.includes(text)), 'nothing of the other is told again').toEqual([])
    expect(new Set(all.map(({ n }) => n)).size, 'one number for each').toBe(all.length)
    const steps = ['The new pipe is in place.', 'The water runs again.', 'The floor is dry.', 'The tap is new. All of it works.', 'I went home.']
    for (const words of [...steps, 'The sink is mended.', 'The tap drips less.', 'The pipe is cut.', 'The drain is open.']) expect(said.filter((text) => text === words).length, `“${words}” is there`).toBe(steps.includes(words) || words === 'The sink is mended.' ? 1 : said.filter((text) => text === words).length ? 1 : 0)
    expect(steps.map((words) => said.indexOf(words)), 'in the order they were told').toEqual([...steps].map((words) => said.indexOf(words)).sort((a, b) => a - b))
    for (let step = 1; step <= 5; step++) expect(said.filter((text) => new RegExp(`\\bstep ${step}\\b`).test(text)).length, `call ${step}`).toBeLessThanOrEqual(step === 1 ? 2 : 1)

    // Harness starts again in the middle of a turn, as it does after a crash: the same holds with what is kept now.
    ends = await world.works(site)
    gate = `says-${world['words']}`
    for (const words of ['The attic is swept.', 'The boxes are gone.']) { passes(gate, words); await sleep(700) }
    await until('it to have read that far', () => texts(site).includes('The boxes are gone.') || null, 60_000, 200)
    const then = kept(site)
    await world.daemon.restart()
    await world.reconnect()
    for (const words of ['The boxes are gone.', 'The hatch is shut.']) { passes(gate, words); await sleep(700) }
    await ends('The attic is done.')
    await until('it to have read the end of that', () => texts(site).includes('The attic is done.') || null, 60_000, 200)
    await sleep(2_000)
    const now = kept(site), later = now.map(({ text }) => text)
    expect(now.slice(0, then.length), 'what was known stands as it was, once more').toEqual(then)
    expect(later.slice(then.length).filter((text) => !/step \d/.test(text))).toEqual(expect.arrayContaining(['The hatch is shut.', 'The attic is done.']))
    for (const words of [...steps, 'The attic is swept.', 'The hatch is shut.', 'The attic is done.']) expect(later.filter((text) => text === words).length, `“${words}” once`).toBe(1)
    // What an agent tells in the very same words a second time may count as one.
    expect(later.filter((text) => text === 'The boxes are gone.').length).toBeLessThanOrEqual(2)

    // Told to Think as news once at most, and there when they ask.
    const batches = world.relay.of('think').map(({ asked }) => asked)
    for (const words of steps) expect(batches.filter((batch) => batch.includes(`| ${words}`)).length, `told to Think: “${words}”`).toBeLessThanOrEqual(1)
    const since = pro.heard.length
    world.tell('Does the water run again?')
    expect((await pro.says(since, 30_000)).text).toContain('It runs again.')
    expect(world.relay.of('talk').at(-1)!.text, 'what stands beside their question').toContain('The water runs again.')
    expect(pro.broken, 'the contract on the cable').toEqual([])
  } catch (error) {
    console.log(`---- kept\n${world.files().filter(({ path }) => path.includes('/events/')).map(({ path, text }) => `${path.split('/').at(-1)}\n${text.slice(-3_000)}`).join('\n')}\n---- why\n${world.why(8)}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-24).join('\n')}`)
    throw error
  } finally { await world.close() }
}, 400_000)
