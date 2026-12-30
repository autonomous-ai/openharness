/**
 * What was, asked for later (devices/harness-pro/docs/chief.md, "What left the page"): what left the page weeks ago is told with its day,
 * though the model says none; it is never opened for a question about now; and after "forget" nothing of it is on this computer.
 * The world of chief.e2e.ts, one of its own for each story.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { Book } from '../src/chief/shared/book.js'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, isMine, ONE_BY_ONE, REAL_CLAUDE } from './harness/chiefWorld.js'
import { sourcesCli, until } from './harness/daemon.js'

const THEN = new Date(Date.now() - 40 * 86_400_000), DAY = `${THEN.getDate()} ${THEN.toLocaleString('en-GB', { month: 'long' })}`

describe.skipIf(!REAL_CLAUDE)('What was', () => {
  const story = (name: string, tell: (world: ChiefWorld, ask: (words: string) => Promise<string>, found: string[]) => Promise<void>) => (ONE_BY_ONE ? it.skipIf(!isMine()) : it.concurrent)(name, async () => {
    const world = await ChiefWorld.start(), mind = new StoryMind(), found: string[] = []
    world.relay.mind = mind.mind
    // It looks back whatever they ask, and says what it found as if it were so.
    mind.hears.push({ when: /payments/i, goesOn: true, answer: (look) => {
      if (!look.results.length) return [{ use: 'look_back', input: { words: 'payments' } }]
      found.push(JSON.stringify(look.results))
      return ['Card payments went live in test.']
    } })
    new Book(world.folder).write('journal', { at: THEN.toISOString(), project: 'Payments', text: 'Card payments went live in test' })
    try {
      await world.agent('payments')
      await world.plug()
      await tell(world, async (words) => { const since = world.pro.heard.length; world.tell(words); return (await world.pro.says(since)).text }, found)
    } catch (error) {
      console.log(`---- heard ${world.pro.heard.map(({ text }) => text).join(' | ')}\n---- found ${found.join('\n')}\n---- why\n${world.why()}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\]|talk/.test(line)).slice(-40).join('\n')}`)
      throw error
    } finally { await world.close() }
    expect(world.pro.broken, 'the contract on the cable').toEqual([])
  }, 300_000)

  story('is told with its day, by code, and is gone once they say forget', async (world, ask, found) => {
    expect(await ask('What did we do on payments last month?')).toContain(`On ${DAY}: Card payments went live in test.`)
    expect(found.join()).toContain(`${DAY}, Payments: Card payments went live in test`)
    await promisify(execFile)(process.execPath, [...process.env.E2E_BUNDLE_PATH ? [process.env.E2E_BUNDLE_PATH] : sourcesCli(), 'chief', 'forget'], { env: { ...world.daemon.env, TMUX_PANE: '' }, encoding: 'utf8' })
    await until('it to be gone', () => !existsSync(join(world.folder, 'journal.jsonl')) || null, 30_000, 100)
    expect(world.files().filter(({ text }) => text.includes('went live in test')).map(({ path }) => path)).toEqual([])
  })

  story('is not opened for a question about now', async (_world, ask, found) => {
    await ask('How is the work on payments now?')
    expect(found.join()).not.toContain('went live')
  })
})
