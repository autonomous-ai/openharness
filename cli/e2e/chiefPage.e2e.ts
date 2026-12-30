/**
 * "What's going on?" (devices/harness-pro/docs/chief.md): of each project they hear what its owner wants to know, in plain words, and never
 * the agents' notes; after a restart the same; and with no model to ask for one word the notes are kept all the same, and Chief answers.
 * The world of chief.e2e.ts, one of its own for each story.
 */
import { describe, expect, it } from 'vitest'
import { Book } from '../src/chief/shared/book.js'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, isMine, ONE_BY_ONE, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

/** As an agent writes it, and as somebody says it across a desk. */
const SHOP = { wrote: 'Row 6 red: 3 of 40 orders lost at the checkout, bar 1.', note: 'Row 6 red: 3 of 40 orders lost at the checkout, bar 1; lane 2 has the fix, joins at 21:00', says: ['The shop loses a few orders at the checkout.', 'The fix joins tonight.'] }
const GARDEN = { wrote: 'Plant list merged, 212 green.', note: 'Plant list merged, 212 green; the photos follow', says: ['The garden has its plant list.', 'The photos come next.'] }
/** What only who builds it knows. */
const NOTES = /\brow\b|\bred\b|\bbar\b|\blane\b|merged|green|212/i

describe.skipIf(!REAL_CLAUDE)('What is going on', () => {
  const story = (name: string, tell: (world: ChiefWorld, ask: (words: string) => Promise<string>) => Promise<void>) => (ONE_BY_ONE ? it.skipIf(!isMine()) : it.concurrent)(name, async () => {
    const world = await ChiefWorld.start(), mind = new StoryMind()
    world.relay.mind = mind.mind
    world.relay.bears = () => 0.99
    // Where nothing was written to be said, the model that talks is asked, and has the notes.
    mind.hears.push({ when: /the garden/i, answer: ['The plants are listed.'] }, { when: /going on/i, answer: ['A few orders got lost in the shop.'] })
    for (const [project, { wrote, note, says }] of [['Shop', SHOP], ['Garden', GARDEN]] as const) mind.writes.push({ when: wrote, project, text: note, en: says })
    try {
      await tell(world, async (words) => { const since = world.pro.heard.length; world.tell(words); return (await world.pro.says(since)).text })
    } catch (error) {
      console.log(`---- heard ${world.pro.heard.map(({ text }) => text).join(' | ')}\n---- the page\n${page(world)}\n---- why\n${world.why()}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\]|cable: (?:chief|voice|dial|open|closed)|voice/.test(line)).slice(-40).join('\n')}`)
      throw error
    } finally { await world.close() }
    expect(world.pro.broken, 'the contract on the cable').toEqual([])
  }, 300_000)
  /** What Chief keeps of the projects. */
  const page = (world: ChiefWorld): string => new Book(world.folder).page()?.text ?? ''
  const work = async (world: ChiefWorld): Promise<void> => {
    const shop = await world.agent('shop'), garden = await world.agent('garden')
    await world.plug()
    await world.says(shop, SHOP.wrote)
    await world.says(garden, GARDEN.wrote)
    await until('both to be on the page', () => (page(world).includes('Row 6 red') && page(world).includes('Plant list merged')) || null, 90_000, 100)
  }

  for (const isAgain of [false, true]) story(`is said in plain words, all of it at once and one alone${isAgain ? ', after a restart too' : ''}`, async (world, ask) => {
    await work(world)
    await until('it to be written what is said of them', () => [SHOP, GARDEN].every(({ says }) => says.every((one) => page(world).includes(one))) || null, 60_000, 100)
    if (isAgain) {
      const asked = world.relay.of('look').length
      await world.daemon.restart()
      await world.reconnect()
      await until('Chief to be there again', () => world.pro.dial.messages.findLast((m) => m.t === 'chief.ready' || m.t === 'chief.gone')?.t === 'chief.ready' || null, 60_000, 100)
      expect(world.relay.of('look').slice(asked).filter(({ asked: text }) => text.includes('The notes:')), 'written anew, with nothing new').toEqual([])
    }
    const all = await ask("What's going on?")
    expect(all).toContain(SHOP.says[0])
    expect(all).toContain(GARDEN.says[0])
    expect(all).not.toMatch(NOTES)
    const one = await ask('And the shop?')
    expect(one).toContain(SHOP.says.join(' '))
    expect(one).not.toMatch(NOTES)
    expect(one).not.toMatch(/garden/i)
  })

  story('is answered, and the notes are kept, when the model is refused for its one word', async (world, ask) => {
    world.relay.bears = world.relay.whom = () => ({ status: 403 })
    await work(world)
    await new Promise((done) => setTimeout(done, 5_000))
    expect(page(world), 'said of it with nobody to bear it out').not.toContain(SHOP.says[0])
    // Notes full of figures are not read out by code: the model that talks has them, and answers.
    const going = await ask("What's going on?")
    expect(going).toContain('A few orders got lost in the shop.')
    expect(going).not.toMatch(NOTES)
    expect(world.relay.of('talk').at(-1)!.text, 'what the model that talks goes by').toContain(SHOP.note)
    expect(await ask('And the garden?')).toContain('The plants are listed.')
    expect(world.relay.of('talk').at(-1)!.text, 'what the model that talks goes by').toContain(GARDEN.note)
    expect(page(world)).toContain(SHOP.note)
    expect(page(world)).toContain(GARDEN.note)
  })
})
