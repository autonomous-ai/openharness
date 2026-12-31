/**
 * A model of the person's own that builds itself (devices/harness-pro/docs/decision-model.md, "How it builds itself"), from the files of old sessions to Chief's
 * pick: they plug a Pro in and do nothing else. What they had told Claude Code and Codex on two computers is read, sent, learned from, and from then on their
 * own model picks. Again in the night, and after its server was away. Nobody is asked for anything, and what leaves for the server holds no key and no name.
 *
 * The server is harness/chiefTrainer.ts, the model that reads the old answers a fake one. All of it is made up.
 */
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, onTestFailed } from 'vitest'
import { LOOK } from '../src/chief/decide/read.js'
import { momentOf } from '../src/chief/decide/trainer.js'
import { chiefFolder } from '../src/chief/folder.js'
import { Book } from '../src/chief/shared/book.js'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefTrainer } from './harness/chiefTrainer.js'
import { answered, asked, goesOn, NEITHER, past, pickOf, range, reads, Shelf, uuid, wood, type Line } from './harness/chiefShelves.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { sourcesCli, until, type IsolatedDaemon } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
/** The shape of a key, not a key. */
const SECRET = `sk-ant-api03-${'q1w2e3r4'.repeat(6)}`

/** The server that the testers' builds asked by itself until 2026-12-31, by `own.url` of their key file: it takes all calls, and its model takes oak. */
class OldServer {
  /** What it was asked, in order. */
  readonly asked: string[] = []
  private isReady = false
  private constructor(private readonly server: Server) {}
  static async start(): Promise<OldServer> {
    let old: OldServer
    const server = createServer((req, res) => {
      const parts: Buffer[] = []
      req.on('data', (part: Buffer) => parts.push(part)).on('end', () => old.answer(`${req.method} ${req.url}`, Buffer.concat(parts).toString('utf8'), res))
    })
    await new Promise<void>((listens) => server.listen(0, '127.0.0.1', listens))
    return old = new OldServer(server)
  }
  /** [daemon]'s key file names it. */
  isIn(daemon: IsolatedDaemon): void {
    const file = join(daemon.env.HOME!, '.config', 'harness', 'pro-relay.key')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')) as object, own: { url: `http://127.0.0.1:${(this.server.address() as AddressInfo).port}` } }), { mode: 0o600 })
  }
  private answer(what: string, body: string, res: ServerResponse): void {
    this.asked.push(what)
    if (what === 'PUT /v1/calls') this.isReady = true
    const letter = /^([A-Z])\. Oak$/m.exec(what === 'POST /v1/chat/completions' ? (JSON.parse(body) as { messages: Array<{ content: string }> }).messages.at(-1)!.content : '')?.[1]
    const top = ['A', 'B'].map((token) => ({ token, logprob: token === letter ? -0.1 : -3 }))
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(letter
      ? { alone: null, choices: [{ logprobs: { content: [{ top_logprobs: top }] } }] }
      : { ready: this.isReady, learning: false, ...(this.isReady && { at: new Date().toISOString(), calls: 120, newest: new Date().toISOString(), right: 40, of: 48, recalled: 38, alone: null }) }))
  }
  async close(): Promise<void> { this.server.closeAllConnections(); await new Promise<void>((closed) => this.server.close(() => closed())) }
}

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

  // Nobody turns it on. For a day there was a word in the settings for that, and whoever had said no, or was never asked, learned nothing (CHIEF_OLD_BUILD: a build of that day).
  // The testers' builds had a server of its own for it, by an address in their key file and a key in the settings (CHIEF_TUNNEL_BUILD: one of those).
  const OLD = process.env.CHIEF_OLD_BUILD, TUNNEL = process.env.CHIEF_TUNNEL_BUILD
  interface Before { build: string; history?: boolean; learned: boolean }
  const updates: Array<[string, Before]> = [
    ...(OLD ? [['an update, where it was on', { build: OLD, history: true, learned: true }], ['an update, where it was off', { build: OLD, history: false, learned: false }], ['an update, where nobody had been asked', { build: OLD, learned: false }]] as Array<[string, Before]> : []),
    ...(TUNNEL ? [['an update, where its model was on a server of its own', { build: TUNNEL, learned: true }]] as Array<[string, Before]> : []),
  ]
  it.each<[string, Before | undefined]>([['a brand-new account', undefined], ...updates])('for everybody, with not a word about it: %s', async (_, before) => {
    const tunnel = before && await OldServer.start()
    const world = await ChiefWorld.start(before ? { mode: 'advice', build: before.build, before: (daemon) => tunnel!.isIn(daemon) } : { isNew: true, mode: null }), story = new StoryMind(), trainer = new ChiefTrainer(), shown: string[] = []
    const chief = (): string => world.log.split('\n').filter((line) => /\[chief\]|past|train/i.test(line)).slice(-25).join('\n')
    onTestFailed(() => { console.log(`---- nights ${trainer.nights.length}, read ${past(world).length}, the old server ${JSON.stringify(tunnel?.asked.slice(-8))}\n${chief()}`) })
    try {
      reads(world, story, shown)
      world.backend.decides = trainer
      trainer.nightMs = 1_500
      trainer.picks = () => ({ option: 'Pine', sure: 0.8 })
      const here = new Shelf(world.daemon, Date.now() - 40 * DAY), site = await world.agent('site')
      here.claude(1, range(1, 40), 1); here.codex(2, range(41, 80), 5); here.claude(3, range(81, 120), 9)
      if (before) {
        const folder = chiefFolder(world.desk.machineId, world.daemon.dataDir)!
        if (before.history !== undefined) new Book(folder).write('settings', { history: before.history })
        await world.plug()
        world.pro.setQuiet(true)
        if (before.learned) {
          await until('it to learn before the update', () => tunnel!.asked.includes('PUT /v1/calls') || null, 150_000, 100)
          expect(await pickOf(world, story, site, 1_000), 'its model of before').toEqual({ by: 'own', pick: 0 })
        } else { await sleep(12_000); expect([past(world).length, tunnel!.asked.includes('PUT /v1/calls')], 'it learned before the update').toEqual([0, false]) }
        expect([trainer.nights.length, trainer.states], 'the old build knew the new way').toEqual([0, 0])
        await world.unplug(world.pro)
        await world.daemon.stop()
        // The checkout, where no bundle of it is named.
        world.daemon['options'].scriptPath = process.env.E2E_BUNDLE_PATH
        tunnel!.asked.length = 0
        await world.daemon.start()
        await world.reconnect()
      }
      const from = world.log.length
      await world.plug()
      if (before) world.pro.setQuiet(true)
      await until('all of it to be read', () => past(world).length >= 120 || null, 150_000, 100)
      await until('it to learn', () => trainer.nights.length || null, 60_000, 50)
      await until('its model to be there', () => trainer.isReady || null, 20_000, 50)
      await sleep(1_000)
      if (!before) world.pro.setQuiet(true)
      expect(past(world)).toHaveLength(120)
      expect(new Set(trainer.nights[0]!.calls.map(({ id }) => id)).size, 'what it had learned from before').toBeGreaterThanOrEqual(120)
      expect(await pickOf(world, story, site, 1_001)).toEqual({ by: 'own', pick: 1 })
      const said = world.pro.heard.map(({ text }) => text), log = world.log.slice(from).split('\n').filter((line) => /their own model/.test(line))
      console.log(`${_}: read ${past(world).length}, nights ${trainer.nights.length}, said ${JSON.stringify(said)}\n${log.join('\n')}`)
      expect(said.filter((text) => /old sessions|learn|server/i.test(text)), 'said of it').toEqual([])
      expect(log[0]).toMatch(/it learns from \d+ calls$/)
      expect(world.log.slice(from).split('\n').filter((line) => /\[chief\].*(?:fail|error|cannot|could not)/i.test(line))).toEqual([])
      expect(tunnel?.asked ?? [], 'the server of before is asked').toEqual([])
      expect(world.pro.broken).toEqual([])
    } finally { trainer.close(); await world.close(); await tunnel?.close() }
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

  it('and from what they type to an agent since Chief is there, though Chief never opened that: it is the last they decided at the next question, and is in the night', async () => {
    const world = await ChiefWorld.start({ clock: true, mode: 'advice' }), story = new StoryMind(), { machineId, window } = world.desk
    // Three minutes and a half before it begins, once the six are over that they work on after they typed it.
    const night = new Date()
    night.setHours(3, 0, 0, 0)
    night.setTime(night.getTime() + momentOf(chiefFolder(machineId, world.daemon.dataDir)!) - 210_000 - 6 * MINUTE)
    if (night.getTime() < Date.now()) night.setDate(night.getDate() + 1)
    const ahead = night.getTime() - Date.now(), now = (): number => Date.now() + ahead, trainer = new ChiefTrainer(true, now)
    onTestFailed(() => { console.log(`---- nights ${trainer.nights.length}, decided ${JSON.stringify(world.decisions().slice(-3))}\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-20).join('\n')}`) })
    try {
      reads(world, story, [])
      world.backend.decides = trainer
      trainer.nightMs = 1_000
      trainer.picks = () => ({ option: 'Pine', sure: 0.8 })
      world.later(ahead)
      onRecord(world.daemon, machineId, 130, now())
      trainer.knows({ at: new Date(now() - 23 * 60 * MINUTE).toISOString(), calls: 105, newest: new Date(now() - 25.5 * 60 * MINUTE).toISOString() })
      const site = await world.agent('site')
      await world.plug()
      world.pro.setQuiet(true)
      await until('Chief to think', () => /the Chief of this computer thinks/.test(world.log) || null, 90_000, 100)
      // No look brings it, and they answer at the keyboard.
      await world.says(site, asked(201))
      await window.turn(site, answered(201))
      await sleep(8_000)
      expect([past(world).length, world.decisions().length], 'read at once, or opened').toEqual([130, 130])
      // Six minutes later. Chief's timer does not see the clock jump, and its next start does.
      world.later(6 * MINUTE)
      const [pid] = world.chiefPids().chief
      process.kill(pid!, 'SIGKILL')
      const typed = await until('what they typed to be kept', () => past(world).find(({ words }) => words === answered(201)) ?? null, 90_000, 100)
      expect(typed).toMatchObject({ how: 'typed', call: 1, question: 'Which wood for shelf 201?', agent: site })
      expect(typed.message).toBeGreaterThan(0)
      expect(past(world)).toHaveLength(131)
      expect(await pickOf(world, story, site, 1_001)).toEqual({ by: 'own', pick: 1 })
      for (const text of trainer.asked.at(-1)!.texts) expect(text.split('What they decided last, the newest last:')[1]).toMatch(/- Which wood for shelf 201\? Proposed: Oak\. They took: Pine\. "Pine for shelf 201\."\n\nWhat they wrote last to their agents, the newest last:\n\n- To [^:\n]+: "Pine for shelf 201\."\n\nWhat they are asked now:/)
      await until('the night', () => trainer.nights.length || null, 240_000, 100)
      expect(trainer.nights[0]!.calls.filter(({ words }) => words === answered(201))).toHaveLength(1)
      expect(world.log).toContain('[chief] past: 1 answers of today looked at, 1 kept')
      expect(world.log, 'their words in the log').not.toMatch(/for shelf \d/)
      expect(world.pro.heard).toEqual([])
    } finally { trainer.close(); await world.close() }
  }, 480_000)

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
