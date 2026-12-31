/**
 * A model of the person's own that builds itself (devices/harness-pro/docs/decision-model.md, "How it builds itself"), from the files of old sessions to Chief's
 * pick: they plug a Pro in and do nothing else. What they had told Claude Code and Codex on two computers is read, sent, learned from, and from then on their
 * own model picks. Again in the night, and after its server was away. Nobody is asked for anything, and what leaves for the server holds no key and no name.
 *
 * The server is harness/chiefTrainer.ts, the model that reads the old answers a fake one. All of it is made up.
 */
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it, onTestFailed } from 'vitest'
import { prompt } from '../src/chief/brain/prompts.js'
import { chiefFolder } from '../src/chief/folder.js'
import { openOwnKey } from '../src/chief/decide/key.js'
import { Book } from '../src/chief/shared/book.js'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefTrainer } from './harness/chiefTrainer.js'
import { ChiefWorld, REAL_CLAUDE, type Desk } from './harness/chiefWorld.js'
import { until, type IsolatedDaemon } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
type Line = Record<string, unknown>
/** The shape of a key, not a key. */
const SECRET = `sk-ant-api03-${'q1w2e3r4'.repeat(6)}`

/** What they once decided: an agent has cut shelf [n], and they say which wood. Every third is pine. */
const wood = (n: number): string => (n % 3 ? 'Oak' : 'Pine')
const asked = (n: number): string => `Shelf ${n} is cut and sanded. Oak, or pine?`
const answered = (n: number): string => `${wood(n)} for shelf ${n}.`
/** The session's id, the same wherever a copy of it lies. */
const uuid = (n: number): string => `0b1c2d3e-0000-4000-8000-${String(n).padStart(12, '0')}`

/** Old sessions, written where the engines of [daemon]'s computer keep theirs. */
class Shelf {
  constructor(private readonly daemon: IsolatedDaemon, private readonly from: number) {}
  private put(root: string, path: string, lines: Line[], last: number): void {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
    utimesSync(file, new Date(last), new Date(last))
  }
  private at(minute: number): string { return new Date(this.from + minute * MINUTE).toISOString() }
  /** One of Claude Code's, with the shelves [ns], and between them what no person says. */
  claude(session: number, ns: number[], day: number, noise: Line[] = []): void {
    const start = day * 24 * 60, base = { isSidechain: false, userType: 'external', cwd: '/Users/kim/work/garden', version: '2.1.300', gitBranch: 'main', sessionId: uuid(session) }
    const lines = ns.flatMap((n, i): Line[] => [
      { ...base, type: 'assistant', message: { type: 'message', role: 'assistant', content: [{ type: 'text', text: asked(n) }] }, timestamp: this.at(start + 2 * i) },
      ...noise.map((one) => ({ ...base, ...one, timestamp: this.at(start + 2 * i) })),
      { ...base, type: 'user', message: { role: 'user', content: answered(n) }, timestamp: this.at(start + 2 * i + 1) },
    ])
    this.put(this.daemon.env.CLAUDE_PROJECTS_DIR!, `-Users-kim-work-garden/${uuid(session)}.jsonl`, lines, this.from + (start + 2 * ns.length) * MINUTE)
  }
  /** One of Codex's; [source] `exec` is a script's. */
  codex(session: number, ns: number[], day: number, source = 'cli'): void {
    const start = day * 24 * 60, item = (minute: number, payload: Line, type = 'response_item'): Line => ({ timestamp: this.at(minute), type, payload })
    const says = (minute: number, role: string, text: string): Line => item(minute, { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] })
    this.put(this.daemon.env.CODEX_HOME!, `sessions/2026/12/01/rollout-2026-12-01T09-00-00-${uuid(session)}.jsonl`, [
      item(start, { id: uuid(session), cwd: '/Users/kim/work/kitchen', source }, 'session_meta'),
      ...ns.flatMap((n, i) => [says(start + 2 * i, 'assistant', asked(n)), says(start + 2 * i + 1, 'user', answered(n))]),
    ], this.from + (start + 2 * ns.length) * MINUTE)
  }
}
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i)

/** The model that reads old answers: a shelf's wood is a decision, everything else settles nothing. [asks]: what it was shown, for one word or for the question. */
function reads(world: ChiefWorld, story: StoryMind, shown: string[]): void {
  const ASK = prompt('past-ask')
  world.relay.mind = (look) => {
    if (look.request.system !== ASK) return story.mind(look)
    shown.push(look.asked)
    const n = /Shelf (\d+)/.exec(look.asked)?.[1]
    return [JSON.stringify({ question: `Which wood for shelf ${n}?`, options: ['Oak', 'Pine'], agent: 0, facts: ['Both are in the yard'], kind: 'design' })]
  }
  world.relay.says = (system, told) => {
    const step = (['past-who', 'past-settles', 'past-which', 'past-so', 'think-proposes'] as const).find((name) => prompt(name) === system)
    if (step) shown.push(told)
    const its = /The owner answered:\n\| (Oak|Pine) for shelf/.exec(told)?.[1]
    return step && { 'past-who': /for shelf \d/.test(told) ? 'person' : 'program', 'past-settles': its ? 'decides' : 'other', 'past-which': its === 'Pine' ? 'b' : 'a', 'past-so': 'yes', 'think-proposes': 'a' }[step]
  }
}
/** Their own key for that server, which nobody hands out: Chief made it by chance. */
const ownKey = (world: ChiefWorld): string => world.files().map(({ text }) => /"own":"([\w-]{43})"/.exec(text)?.[1]).find(Boolean) ?? 'none was made'
const past = (world: ChiefWorld, desk?: Desk) => world.decisions(desk).filter(({ imported }) => imported)

/** An agent asks something of today: what Chief would take, and whose pick that is. */
async function pickOf(world: ChiefWorld, story: StoryMind, agent: string, n: number): Promise<{ by: string; pick: number }> {
  const spoken = `Shelf ${n} is new. Oak, or pine?`
  story.brings.push({ when: `Shelf ${n} is new`, open: { kind: 'design', topic: `Shelf ${n}`, question: `Which wood for shelf ${n}?`, options: ['Oak', 'Pine'], pick: 0, spoken } })
  await world.says(agent, spoken)
  const id = await until('it to wait', () => world.decisions().find(({ question, imported }) => !imported && question === `Which wood for shelf ${n}?`)?.id ?? null, 45_000, 20)
  await sleep(1_500)
  const { by, pick } = world.decisions().find((one) => one.id === id)!
  return { by, pick }
}

describe.skipIf(!REAL_CLAUDE)('Their own model builds itself', () => {
  it('out of the old sessions of two computers, one of them off at first: read, sent once, learned from, and it picks, with nobody doing anything', async () => {
    const world = await ChiefWorld.start({ second: true, mode: 'advice' }), second = world.second!, { pro } = world, story = new StoryMind(), trainer = new ChiefTrainer(), shown: string[] = []
    onTestFailed(() => { console.log(`---- nights ${trainer.nights.length}, read ${past(world).length}\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-25).join('\n')}\n---- second\n${second.daemon.log().split('\n').filter((line) => /chief|past/.test(line)).slice(-12).join('\n')}`) })
    try {
      reads(world, story, shown)
      world.relay.trainer = trainer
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
      await sleep(3_000)
      const { chief: [pid] } = world.chiefPids()
      process.kill(pid!, 'SIGKILL')
      await until('those of the other computer to be read', () => past(world).length >= 110 || null, 150_000, 100)
      await until('it to learn', () => trainer.nights.length || null, 60_000, 50)
      expect(past(world), 'the copy counts twice').toHaveLength(110)
      const words = past(world).map((one) => one.words).sort()
      expect(words).toEqual(range(1, 110).map(answered).sort())
      expect(past(world).filter(({ question, options, call }) => options[call!] !== wood(Number(/\d+/.exec(question)![0]))), 'read the wrong way round').toEqual([])

      // What left for it: every call of theirs, by its own key, and nothing that names a person, an agent, a computer or a key.
      expect(trainer.nights).toHaveLength(1)
      const [{ calls, zone }] = trainer.nights as [typeof trainer.nights[number]], sent = JSON.stringify(calls)
      expect(new Set(calls.map(({ id }) => id)).size).toBeGreaterThanOrEqual(110)
      expect(zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
      expect(trainer.keys).toEqual(new Set([ownKey(world)]))
      expect(sent).not.toMatch(/"(?:agent|machine|topic|saw|message)"|\/Users\/|kim-mac|0b1c2d3e/)
      for (const text of [sent, shown.join('\n'), world.log, ...world.files().map(({ text: kept }) => kept)]) expect(text).not.toContain(SECRET)
      expect(shown.join('\n')).not.toMatch(/shelf 9\d\d|shelf 8\d\d/i)

      // It has learned: the next question has its pick, and nobody did a thing for it or was told.
      await until('its model to be there', () => trainer.isReady(ownKey(world)) || null, 20_000, 50)
      await sleep(500)
      expect(await pickOf(world, story, site, 1_002)).toEqual({ by: 'own', pick: 1 })
      expect(pro.heard.map(({ text }) => text)).toEqual([])
      expect(pro.broken).toEqual([])
      expect(world.log, 'their words in the log').not.toMatch(/for shelf \d/)
    } finally { trainer.close(); await world.close() }
  }, 480_000)

  // Nobody turns it on. For a day there was a word in the settings for that, and whoever had said no, or was never asked, learned nothing.
  const OLD = process.env.CHIEF_OLD_BUILD
  it.each([['a brand-new account', undefined], ...(OLD ? [['an update, where it was on', true], ['an update, where it was off', false], ['an update, where nobody had been asked', null]] : [])] as Array<[string, boolean | null | undefined]>)('for everybody, with not a word about it: %s', async (_, before) => {
    const isNew = before === undefined, world = await ChiefWorld.start(isNew ? { isNew: true, mode: null } : { mode: 'advice', build: OLD! }), story = new StoryMind(), trainer = new ChiefTrainer(), shown: string[] = []
    const chief = (): string => world.log.split('\n').filter((line) => /\[chief\]|past|train/i.test(line)).slice(-25).join('\n')
    onTestFailed(() => { console.log(`---- nights ${trainer.nights.length}, read ${past(world).length}\n${chief()}`) })
    try {
      reads(world, story, shown)
      world.relay.trainer = trainer
      trainer.nightMs = 1_500
      trainer.picks = () => ({ option: 'Pine', sure: 0.8 })
      const here = new Shelf(world.daemon, Date.now() - 40 * DAY), site = await world.agent('site')
      here.claude(1, range(1, 40), 1); here.codex(2, range(41, 80), 5); here.claude(3, range(81, 120), 9)
      if (!isNew) {
        const folder = chiefFolder(world.desk.machineId, world.daemon.dataDir)!
        if (before !== null) new Book(folder).write('settings', { history: before })
        await world.plug()
        world.pro.setQuiet(true)
        if (before) await until('it to learn before the update', () => trainer.nights.length || null, 120_000, 100)
        else { await sleep(12_000); expect([past(world).length, trainer.nights.length], 'it learned before the update').toEqual([0, 0]) }
        await world.unplug(world.pro)
        await world.daemon.stop()
        world.daemon['options'].scriptPath = process.env.E2E_BUNDLE_PATH!
        await world.daemon.start()
        await world.reconnect()
      }
      const from = world.log.length
      await world.plug()
      if (!isNew) world.pro.setQuiet(true)
      await until('all of it to be read', () => past(world).length >= 120 || null, 150_000, 100)
      await until('it to learn', () => trainer.nights.length || null, 60_000, 50)
      await until('its model to be there', () => trainer.isReady(ownKey(world)) || null, 20_000, 50)
      await sleep(1_000)
      if (isNew) world.pro.setQuiet(true)
      expect(past(world)).toHaveLength(120)
      expect((await pickOf(world, story, site, 1_001)).by).toBe('own')
      const said = world.pro.heard.map(({ text }) => text)
      console.log(`${_}: read ${past(world).length}, nights ${trainer.nights.length}, said ${JSON.stringify(said)}`)
      expect(said.filter((text) => /old sessions|learn|server/i.test(text)), 'said of it').toEqual([])
      expect(world.log.slice(from).split('\n').filter((line) => /\[chief\].*(?:fail|error|cannot|could not)/i.test(line))).toEqual([])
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
      book.write('decisions', { id: `p2-${String(i).padStart(10, '0')}`, t: at, agent: uuid(1), machine: machineId, message: 0, kind: 'design', question: `Which wood for shelf ${i}?`, options: ['Oak', 'Pine'], facts: [], spoken: '', call: i % 3 ? 0 : 1, read: 0.99, proposed: 0, pick: -1, why: '', by: 'm', words: answered(i), how: 'typed', called: at, imported: true })
    }
    writeFileSync(join(folder, 'past.json'), JSON.stringify({ pass: 2, began: new Date(now - DAY).toISOString(), looked: n, machines: { [machineId]: 'all' }, isOver: true }), { mode: 0o600 })
  }

  it('learns again in the night where enough is new, and not before that', async () => {
    const world = await ChiefWorld.start({ clock: true }), story = new StoryMind(), { machineId } = world.desk
    // Half a minute before three, by the clock of this computer. It begins at a minute past.
    const night = new Date()
    night.setHours(2, 59, 30, 0)
    if (night.getTime() < Date.now()) night.setDate(night.getDate() + 1)
    const ahead = night.getTime() - Date.now(), now = (): number => Date.now() + ahead, trainer = new ChiefTrainer(false, now)
    onTestFailed(() => { console.log(`---- nights ${JSON.stringify(trainer.nights.map(({ at, calls }) => [new Date(at + ahead).toString(), calls.length]))}\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-15).join('\n')}`) })
    try {
      reads(world, story, [])
      world.relay.trainer = trainer
      trainer.nightMs = 1_000
      world.later(ahead)
      onRecord(world.daemon, machineId, 130, now())
      openOwnKey(new Book(chiefFolder(machineId, world.daemon.dataDir)!))()
      // It learned from the first 105 of them last night.
      trainer.knows(ownKey(world), { at: new Date(now() - 23 * 60 * MINUTE - 30_000).toISOString(), calls: 105, newest: new Date(now() - 25.5 * 60 * MINUTE).toISOString() })
      const begun = Date.now()
      await world.plug()
      world.pro.setQuiet(true)
      await sleep(15_000)
      expect(trainer.nights, 'by day').toEqual([])
      await until('the night', () => trainer.nights.length || null, 120_000, 100)
      console.log(`it began ${Math.round((Date.now() - begun) / 1_000)} s after the plug, at ${new Date(trainer.nights[0]!.at + ahead).toTimeString().slice(0, 8)}`)
      expect(new Date(trainer.nights[0]!.at + ahead).getHours()).toBe(3)
      expect(new Set(trainer.nights[0]!.calls.map(({ id }) => id)).size).toBe(130)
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
      world.relay.trainer = trainer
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
      await until('its model to be there', () => trainer.isReady(ownKey(world)) || null, 20_000, 50)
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
      world.relay.trainer = trainer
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

  it('is not used where it is no better than what they chose before: recalling picks on', async () => {
    const world = await ChiefWorld.start({ mode: 'advice' }), story = new StoryMind(), trainer = new ChiefTrainer(), { machineId } = world.desk
    try {
      reads(world, story, [])
      world.relay.trainer = trainer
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
