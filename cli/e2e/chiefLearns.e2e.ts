/**
 * A model of the person's own that builds itself (devices/harness-pro/docs/decision-model.md, "How it builds itself"), from the files of old sessions to Chief's
 * pick: they plug a Pro in and do nothing else. What they had told Claude Code and Codex on two computers is read, sent, learned from, and from then on their
 * own model picks. Again in the night, and after its server was away. Nobody is asked for anything, and what leaves for the server holds no key and no name.
 *
 * The server is harness/chiefTrainer.ts, the model that reads the old answers a fake one. All of it is made up.
 */
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, onTestFailed } from 'vitest'
import { LOOK } from '../src/chief/decide/read.js'
import { momentOf } from '../src/chief/decide/trainer.js'
import { chiefFolder } from '../src/chief/folder.js'
import { Book } from '../src/chief/shared/book.js'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefTrainer } from './harness/chiefTrainer.js'
import { answered, goesOn, NEITHER, past, pickOf, range, reads, Shelf, uuid, wood, type Line } from './harness/chiefShelves.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { sourcesCli, until, type IsolatedDaemon } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
/** The shape of a key, not a key. */
const SECRET = `sk-ant-api03-${'q1w2e3r4'.repeat(6)}`

describe.skipIf(!REAL_CLAUDE)('Their own model builds itself', () => {
  it('out of the old sessions of two computers, one of them off at first: read, sent once, learned from, and it picks, with nobody doing anything', async () => {
    const world = await ChiefWorld.start({ second: true, mode: 'advice' }), second = world.second!, { pro } = world, story = new StoryMind(), trainer = new ChiefTrainer(), shown: string[] = []
    onTestFailed(() => { console.log(`---- nights ${trainer.nights.length}, read ${past(world).length}\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-25).join('\n')}\n---- second\n${second.daemon.log().split('\n').filter((line) => /chief|past/.test(line)).slice(-12).join('\n')}`) })
    try {
      reads(world, story, shown)
      world.backend.decides = trainer
      trainer.nightMs = 1_500
      trainer.picks = () => ({ option: 'Pine', sure: 0.8 })
      const from = Date.now() - 40 * DAY, here = new Shelf(world.daemon, from), there = new Shelf(second.daemon, from)
      const noise: Line[] = [
        { type: 'user', message: { role: 'user', content: '/compact keep the plan' } }, { type: 'user', message: { role: 'user', content: '<task-notification>shelf done</task-notification>' } },
        { type: 'user', message: { role: 'user', content: '[mab12cd3 from site · Claude Code · Mac 2]\nPine for shelf 900.' } }, { type: 'user', isSidechain: true, message: { role: 'user', content: 'Oak for shelf 901.' } },
        { type: 'user', entrypoint: 'sdk-cli', message: { role: 'user', content: 'Oak for shelf 902.' } }, { type: 'user', message: { role: 'user', content: `the login is ${SECRET}, how far are you?` } },
      ]
      // Seventy here, of both engines, and a script's session; fifty there, of which ten lie here as a copy of the session.
      here.claude(1, range(1, 20), 1, noise); here.claude(2, range(21, 40), 3); here.codex(3, range(41, 60), 5); here.claude(4, range(61, 70), 7)
      here.codex(5, range(800, 810), 8, 'exec')
      there.claude(4, range(61, 70), 7); there.claude(6, range(71, 90), 9); there.codex(7, range(91, 110), 11)

      const site = await world.agent('site')
      await second.daemon.stop()
      await world.plug()
      pro.setQuiet(true)
      await until('all that lies here to be read', () => past(world).length >= 70 || null, 120_000, 100)
      await sleep(2_000)
      expect(past(world)).toHaveLength(70)
      expect(trainer.nights, 'taught with too few').toEqual([])
      expect((await pickOf(world, story, site, 1_001)).by, 'there is no model of theirs yet').not.toBe('own')

      // The other one is on again. Chief goes on where it was, at the latest ten minutes later: here with its next start.
      const before = world.log.length
      await second.daemon.start()
      await world.reconnect(second)
      await until('the two to know of each other', () => /share: \d+ lines from another computer/.test(world.log.slice(before)) || null, 90_000, 100)
      await goesOn(world, 'those of the other computer to be read', () => past(world).length >= 110)
      await until('it to learn', () => trainer.nights.length || null, 60_000, 50)
      expect(past(world), 'the copy counts twice').toHaveLength(110)
      const words = past(world).map((one) => one.words).sort()
      expect(words).toEqual(range(1, 110).map(answered).sort())
      expect(past(world).filter(({ question, options, call }) => (call === null ? 'Neither' : options[call!]) !== wood(Number(/\d+/.exec(question)![0]))), 'read the wrong way round').toEqual([])

      // What left for it: every call of theirs, by the sign-in, and nothing that names a person, an agent, a computer or a key.
      expect(trainer.nights).toHaveLength(1)
      const [{ calls, zone, knew }] = trainer.nights as [typeof trainer.nights[number]], sent = JSON.stringify(calls)
      expect(new Set(calls.map(({ id }) => id)).size).toBeGreaterThanOrEqual(110)
      // And the one that they answered in a way of their own.
      expect(calls.filter(({ words: said }) => said === answered(NEITHER))).toEqual([expect.objectContaining({ call: null, how: 'typed', proposed: 0 })])
      // The pick of before it learned was asked of a question that nobody has answered.
      expect(knew).toBe(110)
      expect(zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
      expect(sent).not.toMatch(/"(?:agent|machine|topic|saw|message)"|\/Users\/|kim-mac|0b1c2d3e/)
      for (const text of [sent, shown.join('\n'), world.log, ...world.files().map(({ text: kept }) => kept)]) expect(text).not.toContain(SECRET)
      expect(shown.join('\n')).not.toMatch(/shelf 9\d\d|shelf 8\d\d/i)

      // It has learned: the next question has its pick, and nobody did a thing for it or was told.
      await until('its model to be there', () => trainer.isReady || null, 20_000, 50)
      await sleep(500)
      expect(await pickOf(world, story, site, 1_002)).toEqual({ by: 'own', pick: 1 })
      expect(pro.heard.map(({ text }) => text)).toEqual([])
      expect(pro.broken).toEqual([])
      expect(world.log, 'their words in the log').not.toMatch(/for shelf \d/)
    } finally { trainer.close(); await world.close() }
  }, 480_000)

  it('of a brand-new account too, with not a word about it', async () => {
    const world = await ChiefWorld.start({ isNew: true, mode: null }), story = new StoryMind(), trainer = new ChiefTrainer(), shown: string[] = []
    const chief = (): string => world.log.split('\n').filter((line) => /\[chief\]|past|train/i.test(line)).slice(-25).join('\n')
    onTestFailed(() => { console.log(`---- nights ${trainer.nights.length}, read ${past(world).length}\n${chief()}`) })
    try {
      reads(world, story, shown)
      world.backend.decides = trainer
      trainer.nightMs = 1_500
      trainer.picks = () => ({ option: 'Pine', sure: 0.8 })
      const here = new Shelf(world.daemon, Date.now() - 40 * DAY), site = await world.agent('site')
      here.claude(1, range(1, 40), 1); here.codex(2, range(41, 80), 5); here.claude(3, range(81, 120), 9)
      await world.plug()
      await until('all of it to be read', () => past(world).length >= 120 || null, 150_000, 100)
      await until('it to learn', () => trainer.nights.length || null, 60_000, 50)
      await until('its model to be there', () => trainer.isReady || null, 20_000, 50)
      await sleep(1_000)
      world.pro.setQuiet(true)
      expect(past(world)).toHaveLength(120)
      expect(new Set(trainer.nights[0]!.calls.map(({ id }) => id)).size).toBeGreaterThanOrEqual(120)
      expect(await pickOf(world, story, site, 1_001)).toEqual({ by: 'own', pick: 1 })
      const said = world.pro.heard.map(({ text }) => text), log = world.log.split('\n').filter((line) => /their own model/.test(line))
      expect(said.filter((text) => /old sessions|learn|server/i.test(text)), 'said of it').toEqual([])
      expect(log[0]).toMatch(/it learns from \d+ calls$/)
      expect(world.log.split('\n').filter((line) => /\[chief\].*(?:fail|error|cannot|could not)/i.test(line))).toEqual([])
      expect(world.pro.broken).toEqual([])
    } finally { trainer.close(); await world.close() }
  }, 480_000)

  /** Calls of before, on record already, each a day older than the next: [n] of them, and Chief no longer looks back. */
  const onRecord = (daemon: IsolatedDaemon, machineId: string, n: number, now: number): void => {
    const folder = chiefFolder(machineId, daemon.dataDir)!
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const book = new Book(folder)
    for (let i = 1; i <= n; i++) {
      const at = new Date(now - (n + 1 - i) * 60 * MINUTE).toISOString()
      book.write('decisions', { id: `p2-${String(i).padStart(10, '0')}`, t: at, agent: uuid(1), machine: machineId, message: 0, kind: 'design', question: `Which wood for shelf ${i}?`, options: ['Oak', 'Pine'], facts: [], spoken: '', call: i === NEITHER ? null : i % 3 ? 0 : 1, read: 0.99, proposed: 0, pick: -1, why: '', by: 'm', words: answered(i), how: 'typed', called: at, imported: true })
    }
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: LOOK, began: new Date(now - DAY).toISOString(), looked: n, machines: { [machineId]: 'all' }, isAll: true }), { mode: 0o600 })
  }

  it('learns again in the night where enough is new, and not before that', async () => {
    const world = await ChiefWorld.start({ clock: true }), story = new StoryMind(), { machineId } = world.desk
    // A minute and a half before it begins, by the clock of this computer: at a moment of their own in the hour after three.
    const night = new Date()
    night.setHours(3, 0, 0, 0)
    night.setTime(night.getTime() + momentOf(chiefFolder(machineId, world.daemon.dataDir)!) - 90_000)
    if (night.getTime() < Date.now()) night.setDate(night.getDate() + 1)
    const begun = Date.now(), ahead = night.getTime() - begun, now = (): number => Date.now() + ahead, trainer = new ChiefTrainer(false, now)
    onTestFailed(() => { console.log(`---- nights ${JSON.stringify(trainer.nights.map(({ at, calls }) => [new Date(at + ahead).toString(), calls.length]))}\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-15).join('\n')}`) })
    try {
      reads(world, story, [])
      world.backend.decides = trainer
      trainer.nightMs = 1_000
      world.later(ahead)
      onRecord(world.daemon, machineId, 130, now())
      // It learned from the first 105 of them last night.
      trainer.knows({ at: new Date(now() - 23 * 60 * MINUTE).toISOString(), calls: 105, newest: new Date(now() - 25.5 * 60 * MINUTE).toISOString() })
      await world.plug()
      world.pro.setQuiet(true)
      await until('it to be asked where it stands', () => trainer.states || null, 60_000, 100)
      await sleep(begun + 90_000 - 5_000 - Date.now())
      expect(trainer.nights, 'by day').toEqual([])
      await until('the night', () => trainer.nights.length || null, 60_000, 100)
      console.log(`it began ${Math.round((Date.now() - begun) / 1_000)} s after the clock was set, at ${new Date(trainer.nights[0]!.at + ahead).toTimeString().slice(0, 8)}`)
      expect(new Date(trainer.nights[0]!.at + ahead).getHours()).toBe(3)
      expect(new Set(trainer.nights[0]!.calls.map(({ id }) => id)).size).toBe(130)
      expect(trainer.nights[0]!.calls.filter(({ call }) => call === null)).toHaveLength(1)
      await sleep(5_000)
      expect(trainer.nights, 'twice in a night').toHaveLength(1)
      expect(world.pro.heard).toEqual([])
    } finally { trainer.close(); await world.close() }
  }, 240_000)

  it('goes on once its server is there again; until then what they chose before picks, and nobody hears of any of it', async () => {
    const world = await ChiefWorld.start({ mode: 'advice' }), story = new StoryMind(), trainer = new ChiefTrainer(), { machineId } = world.desk
    onTestFailed(() => { console.log(`---- nights ${trainer.nights.length}\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-15).join('\n')}`) })
    try {
      reads(world, story, [])
      world.backend.decides = trainer
      world.relay.recalls = () => 'Oak'
      trainer.nightMs = 1_000
      trainer.isDown = true
      trainer.picks = () => ({ option: 'Pine', sure: 0.8 })
      onRecord(world.daemon, machineId, 120, Date.now())
      const site = await world.agent('site')
      await world.plug()
      world.pro.setQuiet(true)
      expect(await pickOf(world, story, site, 1_001)).toMatchObject({ pick: 0 })
      expect(world.decisions().find(({ question }) => question.endsWith('1001?'))!.beside, 'nothing they chose before was beside it').toBeGreaterThan(0)
      expect(trainer.nights).toEqual([])
      expect(world.log.split('\n').filter((line) => /their own model: it could not be asked/.test(line))).toHaveLength(1)
      // It is there again, and Harness starts anew: else it is asked again ten minutes later, and then after twice as long each time.
      trainer.isDown = false
      await world.daemon.stop()
      await world.daemon.start()
      await world.reconnect()
      await until('it to learn', () => trainer.nights.length || null, 90_000, 50)
      await until('its model to be there', () => trainer.isReady || null, 20_000, 50)
      await until('the Pro to have Chief again', () => world.pro.waiting !== null || null, 60_000, 50)
      world.pro.setQuiet(true)
      expect(await pickOf(world, story, site, 1_002)).toEqual({ by: 'own', pick: 1 })
      expect(world.pro.heard.map(({ text }) => text).filter((text) => /model|learn|train/i.test(text))).toEqual([])
    } finally { trainer.close(); await world.close() }
  }, 300_000)

  // Ten minutes of standing still: by hand, and beside something else (E2E_LONG=1).
  it.skipIf(!process.env.E2E_LONG)('goes on by itself ten minutes later: with a computer that was off, and with its server that was away', async () => {
    const world = await ChiefWorld.start({ second: true, mode: 'advice' }), second = world.second!, story = new StoryMind(), trainer = new ChiefTrainer()
    onTestFailed(() => { console.log(`---- nights ${trainer.nights.length}, read ${past(world).length}\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-25).join('\n')}`) })
    try {
      reads(world, story, [])
      world.backend.decides = trainer
      trainer.nightMs = 1_000
      trainer.isDown = true
      const from = Date.now() - 40 * DAY
      new Shelf(world.daemon, from).claude(1, range(1, 60), 1)
      new Shelf(second.daemon, from).codex(2, range(61, 120), 3)
      await second.daemon.stop()
      await world.plug()
      world.pro.setQuiet(true)
      await until('all that lies here to be read', () => past(world).length >= 60 || null, 120_000, 100)
      const at = Date.now()
      await second.daemon.start()
      await world.reconnect(second)
      await until('those of the other computer to be read', () => past(world).length >= 120 || null, 12 * MINUTE, 1_000)
      console.log(`the other computer was read ${Math.round((Date.now() - at) / 1_000)} s after it was on`)
      await sleep(2_000)
      expect(trainer.nights).toEqual([])
      const back = Date.now()
      trainer.isDown = false
      await until('it to learn', () => trainer.nights.length || null, 25 * MINUTE, 1_000)
      console.log(`it learned ${Math.round((Date.now() - back) / 1_000)} s after its server was there`)
      expect(new Set(trainer.nights[0]!.calls.map(({ id }) => id)).size).toBe(120)
      expect(world.pro.heard).toEqual([])
    } finally { trainer.close(); await world.close() }
  }, 45 * MINUTE)

  it('is gone from its server as well once they have Chief forget, and learns from nothing of before again', async () => {
    const world = await ChiefWorld.start({ mode: 'advice' }), story = new StoryMind(), trainer = new ChiefTrainer(), { machineId } = world.desk
    onTestFailed(() => { console.log(`---- nights ${trainer.nights.length}, forgotten ${trainer.forgotten}\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-15).join('\n')}`) })
    try {
      reads(world, story, [])
      world.backend.decides = trainer
      trainer.nightMs = 1_000
      onRecord(world.daemon, machineId, 120, Date.now())
      new Shelf(world.daemon, Date.now() - 40 * DAY).claude(1, range(1, 20), 1)
      await world.plug()
      world.pro.setQuiet(true)
      await until('its model to be there', () => trainer.isReady || null, 90_000, 50)
      expect([trainer.nights.length, trainer.forgotten]).toEqual([1, 0])
      await promisify(execFile)(process.execPath, [...process.env.E2E_BUNDLE_PATH ? [process.env.E2E_BUNDLE_PATH] : sourcesCli(), 'chief', 'forget'], { env: { ...world.daemon.env, TMUX_PANE: '' }, encoding: 'utf8' })
      await until('it to be forgotten there', () => trainer.forgotten || null, 60_000, 50)
      await sleep(10_000)
      expect([trainer.isReady, trainer.nights.length, trainer.forgotten]).toEqual([false, 1, 1])
      expect(world.decisions()).toEqual([])
    } finally { trainer.close(); await world.close() }
  }, 240_000)

  it('is not used where it is no better than what they chose before: recalling picks on', async () => {
    const world = await ChiefWorld.start({ mode: 'advice' }), story = new StoryMind(), trainer = new ChiefTrainer(), { machineId } = world.desk
    try {
      reads(world, story, [])
      world.backend.decides = trainer
      world.relay.recalls = () => 'Oak'
      trainer.nightMs = 1_000
      trainer.isBetter = false
      trainer.picks = () => ({ option: 'Pine', sure: 0.99 })
      onRecord(world.daemon, machineId, 120, Date.now())
      const site = await world.agent('site')
      await world.plug()
      world.pro.setQuiet(true)
      await until('it to learn', () => trainer.nights.length || null, 60_000, 50)
      await sleep(3_000)
      const { by, pick } = await pickOf(world, story, site, 1_001)
      expect([by === 'own', pick]).toEqual([false, 0])
    } finally { trainer.close(); await world.close() }
  }, 200_000)
})
