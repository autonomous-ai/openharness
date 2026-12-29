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

describe.skipIf(!REAL_CLAUDE)('One Chief on two computers', () => {
  const story = (name: string, tell: (world: ChiefWorld, second: Desk, mind: StoryMind) => Promise<void>, ms = 240_000) => it.concurrent(name, async ({ onTestFailed }) => {
    const world = await ChiefWorld.start({ second: true })
    onTestFailed(() => {
      for (const [which, { daemon }] of [['first', world.desk], ['second', world.second!]] as const) console.log(`---- the ${which} computer's log\n${daemon.log().split('\n').filter((line) => /chief|share|talk|think|devices\]|lane/i.test(line)).slice(-60).join('\n')}`)
    })
    const mind = new StoryMind([], [{ when: /from now on/i, answer: (look) => [{ use: 'remember', input: { words: said(look) } }, 'Got it.'] }])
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
  /** Whether anything Chief keeps on [desk] holds [words]. */
  const holds = (world: ChiefWorld, desk: Desk, words: string): boolean => existsSync(join(desk.daemon.dataDir, 'chief')) && world.files(desk).some(({ text }) => text.includes(words))
  const readies = (desk: Desk): number => desk.daemon.log().split('\n').filter((line) => /\[chief\].* ready · /.test(line)).length
  const harness = async (desk: Desk, ...args: string[]): Promise<string> =>
    (await promisify(execFile)(process.execPath, [...sourcesCli(), ...args], { env: { ...desk.daemon.env, TMUX_PANE: '' }, encoding: 'utf8' })).stdout.trim()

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
