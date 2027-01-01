/**
 * Somebody new, from the first plug to a model of their own: they are signed in to Harness, and that is all they have. No key file, no setting, nobody who
 * asks them anything. Chief's model, its voice and the model of their decisions all come by the sign-in (devices/harness-pro/docs/decision-model.md).
 * Two computers with old sessions, one of them off at first. The world of chief.e2e.ts, and what they decided is harness/chiefShelves.ts.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, onTestFailed } from 'vitest'
import { momentOf } from '../src/chief/decide/trainer.js'
import { StoryMind } from './harness/chiefMind.js'
import { KEY } from './harness/chiefRelay.js'
import { answered, goesOn, NEITHER, past, pickOf, range, reads, Shelf } from './harness/chiefShelves.js'
import { ChiefTrainer } from './harness/chiefTrainer.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const DAY = 24 * 60 * 60_000

describe.skipIf(!REAL_CLAUDE)('Somebody who has a sign-in and nothing else', () => {
  it('has a pick on the first day, a model of their own the same day, and a better one after the night', async () => {
    const world = await ChiefWorld.start({ second: true, key: null, isNew: true, mode: null, clock: true }), second = world.second!, { pro } = world
    let ahead = 0
    const story = new StoryMind(), trainer = new ChiefTrainer(false, () => Date.now() + ahead)
    onTestFailed(() => { console.log(`---- nights ${JSON.stringify(trainer.nights.map(({ knew, calls }) => [knew, calls.length]))}, read ${past(world).length}, heard ${JSON.stringify(pro.heard.map(({ text }) => text))}\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-25).join('\n')}`) })
    const ids = (night: number): Set<string> => new Set(trainer.nights[night]!.calls.filter(({ call }) => call !== undefined).map(({ id }) => id))
    const onTheRow = (n: number): Promise<string> => until('the pick on its row', () => pro.rows.find(({ topic }) => topic === `Shelf ${n}`)?.pick ?? null, 15_000, 50)
    try {
      reads(world, story, [])
      world.relay.recalls = () => 'Oak'
      world.backend.chief = { url: world.relay.url, key: KEY }
      world.backend.decides = trainer
      trainer.nightMs = 1_500
      trainer.picks = () => ({ option: 'Pine', sure: 0.8 })
      for (const { daemon } of [world.desk, second]) expect(existsSync(join(daemon.env.HOME!, '.config', 'harness', 'pro-relay.key'))).toBe(false)
      const from = Date.now() - 40 * DAY, here = new Shelf(world.daemon, from), there = new Shelf(second.daemon, from)
      for (const n of [0, 1, 2]) here.claude(n + 1, range(40 * n + 1, 40 * n + 40), n + 1)
      there.claude(4, range(121, 180), 5); there.codex(5, range(181, 240), 6)
      const site = await world.agent('site')
      await second.daemon.stop()

      // They plug it in. It says who it is, by the voice of the sign-in, and reads what lies here.
      await world.plug()
      await until('all that lies here to be read', () => past(world).length >= 120 || null, 240_000, 100)
      const first = await pickOf(world, story, site, 1_001)
      expect([first.pick, first.by === 'own', await onTheRow(1_001)]).toEqual([0, false, 'Oak'])
      expect(trainer.nights, 'it began while more was to come').toEqual([])

      // The other computer is on. With a hundred and fifty it learns, by day, and does not wait for the rest.
      await second.daemon.start()
      await world.reconnect(second)
      // It has nothing of Chief's to tell, and hears all of it.
      await until('the two to know of each other', () => /share: \d+ lines from another computer/.test(second.daemon.log()) || null, 90_000, 100)
      await goesOn(world, 'it to learn', () => trainer.nights.length > 0)
      expect(ids(0).size).toBeGreaterThanOrEqual(150)
      expect(trainer.nights[0]!.calls.filter(({ call }) => call === null).map(({ words }) => words), 'what they wanted in a way of their own').toEqual([answered(NEITHER)])
      await until('its model to be there', () => trainer.isReady || null, 20_000, 50)
      await until('all to be read', () => past(world).length >= 240 || null, 180_000, 100)
      expect(ids(0).size, 'it waited for the last of them').toBeLessThan(240)
      await sleep(500)
      expect([await pickOf(world, story, site, 1_002), await onTheRow(1_002)]).toEqual([{ by: 'own', pick: 1 }, 'Pine'])

      // They decide something at the other computer.
      const shed = await world.agent('shed', second)
      await pickOf(world, story, shed, 1_003, second)
      story.settles.push({ when: 'Pine for shelf 1003', is: 'answered', option: 1 })
      second.window.send('message', { agentId: shed, content: 'Pine for shelf 1003.' })
      const its = await until('that to be decided', () => world.decisions().find(({ question, call }) => question === 'Which wood for shelf 1003?' && call !== undefined) ?? null, 90_000, 100)
      expect(its.call).toBe(1)

      // The night, half a minute from now by the computers' clocks.
      expect(trainer.nights).toHaveLength(1)
      const night = new Date(), moment = momentOf(world.folder)
      night.setHours(3, 0, 0, 0)
      night.setTime(night.getTime() + moment - 30_000)
      if (night.getTime() < Date.now()) night.setDate(night.getDate() + 1)
      ahead = night.getTime() - Date.now()
      world.later(ahead)
      // Chief starts anew, as after an update: a clock that is moved on moves none of its timers.
      process.kill(world.chiefPids().chief[0]!, 'SIGKILL')
      await until('the night', () => trainer.nights.length > 1 || null, 90_000, 100)
      expect(new Date(trainer.nights[1]!.at + ahead).getHours()).toBe(3)
      expect([ids(1).size >= 241, ids(1).has(its.id)]).toEqual([true, true])

      // Nobody asked them for anything, or told them of a model. And the server's key is the only one that the relay ever saw.
      expect(pro.heard.map(({ text }) => text).filter((text) => /model|learn|train|\bkey\b|sign in|permission/i.test(text))).toEqual([])
      expect([...world.relay.keys]).toEqual([KEY])
      expect(world.log, 'their words in the log').not.toMatch(/for shelf \d/)
      expect(pro.broken).toEqual([])
    } finally { trainer.close(); await world.close() }
  }, 900_000)
})
