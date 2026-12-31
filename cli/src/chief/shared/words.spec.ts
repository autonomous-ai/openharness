// The person's computers, each with its own folder, a Listen that writes its agents' words as a process of its own does, and
// the exchange between them on a network that a test can cut: what one's agents said is at the others whole, in order and once.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Kept, type KeptLine } from '../listen/kept.js'
import type { ChiefMessage } from '../types.js'
import { AGAIN_MS, BEHIND_BYTES, FILES_MOST, GATHER_MS, LEAVE, PACK_BYTES, RETRY_MOST_MS, RETRY_MS, ROWS_MOST, rowIn, Words, type AgentRow, type WordsDeps } from './words.js'
import { KEYS } from '../listen/testing/keys.js'

/** Every look at the disk by its name; and the files that another program holds, as a scanner on Windows does. */
const looks = vi.hoisted((): string[] => [])
const held = vi.hoisted(() => new Set<string>())
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>(), names = ['openSync', 'readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'existsSync', 'readSync', 'rmSync', 'appendFileSync'] as const
  const counted = Object.fromEntries(names.map((name) => [name, (...args: unknown[]) => {
    looks.push(`${name} ${String(args[0])}`)
    if (held.has(String(args[0])) && /^(?:open|rm|append)/.test(name)) throw Object.assign(new Error('held: SECRET'), { code: 'EBUSY' })
    return (real[name] as (...args: unknown[]) => unknown)(...args)
  }]))
  return { ...real, ...counted, default: { ...real, ...counted } }
})

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
const NOW = Date.parse('2026-12-30T03:00:00.000Z')
type Payload = { v: number; t: string; pro: Record<string, string>; forgotten?: string; told: number; have?: { run?: string; n: number }; words?: { run: string; from: number; to: number; newest: number }; states?: { on: string; rev: number; from?: number; more?: true }; purges?: number; pack?: string }
type Body = { words?: Record<string, ChiefMessage[]>; states?: AgentRow[]; gone?: string[]; purged?: Array<[number, string]> }

let root: string
let net: Computer[]
/** Every request, and the answer it got. */
let sent: Array<{ from: string; to: string; bytes: number; said: Payload; answer?: Payload }>
let cut: Set<string>
/** What befalls a request: it is lost, or its answer is. */
let fault: ((request: number, deliver: () => Promise<unknown>) => Promise<void>) | null
let warnings: string[]
/** Whatever any agent said. */
let spoken: Set<string>

class Computer {
  folder: string
  isOn = true
  isOld = false
  isSignedIn = true
  skew = 0
  readonly lines: string[] = []
  readonly changes: string[] = []
  /** The numbers of the lines its followers were told were not the person's. */
  readonly tookBack: number[][] = []
  readonly turns: boolean[] = []
  readonly apps: boolean[] = []
  rows: AgentRow[] = []
  accounts: import('../listen/accounts.js').AccountThere[] = []
  words: Words
  /** When the person last had everything forgotten, as Chief's notes know it. */
  forgotten: string | undefined
  listen: Kept
  /** The letters of Listen's count. */
  run: string
  private n = 0
  constructor(readonly id: string) {
    this.folder = join(root, id)
    this.run = `run-${id.length}`
    this.listen = new Kept(this.folder)
    this.count()
    this.words = this.start()
    net.push(this)
  }

  now = (): number => Date.now() + this.skew
  start(): Words {
    return new Words({
      folder: () => (this.isSignedIn ? this.folder : null), self: () => this.id,
      computers: () => net.filter((other) => other !== this).map(({ id, isOn }) => ({ id, isOn })),
      ask: (to, payload) => ask(this, net.find(({ id }) => id === to)!, payload),
      forgotten: () => this.forgotten,
      accounts: () => this.accounts,
      apps: (isOn) => { this.apps.push(isOn) },
      states: () => this.rows, changed: (machine, tookBack) => { this.changes.push(machine); if (tookBack) this.tookBack.push(tookBack) }, turned: (isOn) => { this.turns.push(isOn) },
      log: (line) => { this.lines.push(line) }, now: this.now,
    })
  }
  /** A Pro was there: it need not stay. */
  async plug(): Promise<this> { this.words.proCame(); this.words.proWent(); await quiet(); return this }
  /** The devices process is killed and starts again. */
  restart(): void { this.words.stop(); this.words = this.start(); this.words.listed() }
  count(): void { writeFileSync(join(this.folder, 'own.json'), JSON.stringify({ run: this.run, n: this.n, reached: {} })) }
  /** Listen's count could not be carried on: it has other letters, and begins at [n]. */
  countAnew(run: string, n: number): void { this.run = run; this.n = n; this.listen = new Kept(this.folder); this.count() }
  /** Listen writes at the count's next numbers, whatever the clock says. */
  writeNext(agent: string, ...texts: string[]): void {
    const lines = texts.map((text) => ({ at: new Date(this.now()).toISOString(), from: 'agent' as const, text }))
    for (const text of texts) spoken.add(text)
    this.n = this.listen.append(this.id, agent, lines, this.n).at(-1)!.n
    this.count()
  }
  /** The person said forget here, or at [time] at another computer, as the notes bring it: all of Chief's is deleted but the
   *  notes, which have the time (book.ts), and Listen begins anew. */
  async forget(time = new Date(this.now()).toISOString()): Promise<void> {
    for (const name of ['events', 'words.json', 'pro.json', 'own.json']) rmSync(join(this.folder, name), { recursive: true, force: true })
    this.forgotten = time
    this.listen = new Kept(this.folder)
    this.run += 'f'
    this.count()
    await this.words.forgotAll()
  }
  /** Listen writes, as it does: its number and its place in the line. */
  write(agent: string, texts: string[], more: Partial<KeptLine> = {}): void {
    for (const text of texts) spoken.add(text)
    this.n = Math.max(this.n, Math.floor(this.now() / 1_000))
    const lines = texts.map((text) => ({ at: new Date(this.now()).toISOString(), from: 'agent' as const, text, place: { f: 'SECRET-place', at: 7 }, ...more }))
    this.n = this.listen.append(this.id, agent, lines, this.n).at(-1)!.n
    this.count()
  }
  say(agent: string, ...texts: string[]): void { this.write(agent, texts); this.words.wrote('words') }
  stand(...rows: AgentRow[]): void { this.rows = rows; this.words.wrote('states') }
  /** Every word of [machine]'s agents that is here, as the parts of Chief read them. */
  has(machine: string): Record<string, ChiefMessage[]> {
    const kept = new Kept(this.folder), at = join(this.folder, 'events', machine)
    return Object.fromEntries((existsSync(at) ? readdirSync(at) : []).sort().map((name) => name.slice(0, -'.jsonl'.length)).map((agent) => [agent, kept.read(machine, agent, { limit: Infinity })]))
  }
  /** Its words' own file, as it is on the disk. */
  saved(): { had: Record<string, { n: number }>; carried?: { mark: string } } { return JSON.parse(readFileSync(join(this.folder, 'words.json'), 'utf8')) as ReturnType<Computer['saved']> }
  file(machine: string, agent: string): string { return join(this.folder, 'events', machine, `${agent}.jsonl`) }
  texts(machine: string): string[] { return Object.values(this.has(machine)).flat().sort((a, b) => a.n - b.n).map(({ text }) => text) }
}

async function ask(from: Computer, to: Computer, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const text = JSON.stringify(payload), one: (typeof sent)[number] = { from: from.id, to: to.id, bytes: text.length, said: (payload.chief as { words: Payload }).words }
  sent.push(one)
  await new Promise((next) => setImmediate(next))
  if (!from.isOn || !to.isOn || cut.has(from.id + to.id) || cut.has(to.id + from.id)) throw new Error('notice_post timed out')
  if (to.isOld) throw new Error('UNSUPPORTED')
  const deliver = async (): Promise<Record<string, unknown>> => JSON.parse(JSON.stringify(await to.words.heard(from.id, (JSON.parse(text) as { chief: { words: unknown } }).chief.words))) as Record<string, unknown>
  await fault?.(sent.length, deliver)
  const answer = await deliver()
  one.answer = (answer.chief as { words: Payload } | undefined)?.words
  one.bytes += JSON.stringify(answer).length
  return answer
}
/** Until nothing is on its way: the files and the packing take real time, the clock none. */
async function quiet(): Promise<void> {
  for (let still = 0; still < 4; still++) {
    await new Promise((next) => setImmediate(next))
    for (const { words } of net) {
      const { working, peers } = words as unknown as { working: Promise<unknown>; peers: Map<string, { exchanging: Promise<void> | null }> }
      await working
      for (const { exchanging } of peers.values()) if (exchanging) { still = 0; await exchanging }
    }
  }
}
/** In steps where one request comes of another: each is over before the clock goes on. */
async function pass(ms: number, step = ms): Promise<void> {
  for (let left = ms; left > 0; left -= step) { await vi.advanceTimersByTimeAsync(Math.min(step, left)); await quiet() }
}
const body = (said: Payload | undefined): Body => (said?.pack ? JSON.parse(gunzipSync(Buffer.from(said.pack, 'base64')).toString()) as Body : {})
const row = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({ id, name: `Name of ${id}`, engine: 'Claude Code', folder: 'garden', state: 'idle', at: new Date(NOW).toISOString(), ...more })
/** Words that no packing makes small. */
const drawn = (seed: number, count: number): string => Array.from({ length: count }, (_, i) => ((seed * 7_919 + i * 104_729) % 1_000_003).toString(36)).join(' ')
const same = (...computers: Computer[]): void => {
  const [first, ...others] = computers
  for (const other of others) expect(other!.has(first!.id)).toEqual(first!.has(first!.id))
}
/** Two that know each other, with a Pro at the desk. */
async function pair(): Promise<[Computer, Computer]> {
  const desk = new Computer('desk'), laptop = new Computer('laptop')
  await desk.plug()
  sent = []
  return [desk, laptop]
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'chief-words-'))
  vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  net = []; sent = []; cut = new Set(); fault = null; warnings = []; spoken = new Set(); looks.length = 0; held.clear()
  vi.spyOn(console, 'warn').mockImplementation((line: string) => { warnings.push(line) })
})
afterEach(() => {
  for (const { words } of net) words.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
  // Whatever broke: no word, path, name or id of an agent, a computer or a conversation in the log.
  for (const line of [...net.flatMap(({ lines }) => lines), ...warnings]) {
    expect(line).not.toMatch(/desk|laptop|mini|SECRET|agent-|garden|chief-words|jsonl|text \d|run-|ghp_|[/\\]/)
    for (const text of spoken) expect(line.includes(text.slice(0, 60)), 'an agent\'s words are in the log').toBe(false)
  }
  rmSync(root, { recursive: true, force: true })
})

describe('words', () => {
  it('are at a computer with a Pro 2 s after the first of them, in one request, as they are shared and no more', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'one')
    await pass(1_000)
    laptop.write('agent-b', ['two'], { from: 'person' }); laptop.write('agent-a', ['three'], { update: true, aside: true }); laptop.words.wrote('words')
    await pass(GATHER_MS - 1_001)
    expect(sent).toEqual([])
    await pass(1)
    expect(desk.texts('laptop')).toEqual(['one', 'two', 'three'])
    same(laptop, desk)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.bytes).toBeLessThan(1_500)
    expect(JSON.stringify(body(sent[0]!.said))).not.toContain('place')
    expect(readFileSync(join(desk.folder, 'events', 'laptop', 'agent-a.jsonl'), 'utf8')).not.toContain('place')
    // Read off its screen, there and here, and found as told in passing: a search looks for that at a line's end.
    expect(desk.has('laptop')['agent-a']!.at(-1)).toMatchObject({ onScreen: true, update: true })
    expect(readFileSync(join(desk.folder, 'events', 'laptop', 'agent-a.jsonl'), 'utf8')).toMatch(/"update":true\}\n$/)
    expect(desk.changes).toContain('laptop')
    // Nothing of the desk's goes to a computer with no Pro.
    desk.say('agent-c', 'mine')
    await pass(MINUTE)
    expect(sent).toHaveLength(1)
    expect(laptop.has('desk')).toEqual({})
  })

  it('ask nothing while nothing is new, but once an hour, with nothing in it', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'one')
    laptop.stand(row('agent-a'))
    await pass(GATHER_MS)
    sent = []
    looks.length = 0
    await pass(50 * MINUTE)
    // The clock alone looks at nothing.
    expect(looks).toEqual([])
    laptop.words.wrote('words'); laptop.stand(row('agent-a'))
    await pass(5 * MINUTE)
    expect(sent).toEqual([])
    looks.length = 0
    await pass(24 * AGAIN_MS - 55 * MINUTE, 30 * MINUTE)
    // Of a day's 24 hours at both: whether files are there and how long they are. None is opened but Listen's count, and the oldest line for its age.
    expect(looks.filter((look) => /^(?:open|readF)/.test(look) && !look.endsWith('own.json')).length).toBeLessThan(8)
    expect(looks.length / 24).toBeLessThan(60)
    expect(sent).toHaveLength(24)
    for (const { said, answer, from } of sent) {
      expect(from).toBe('desk')
      for (const one of [said, answer!]) expect(one).not.toHaveProperty('pack')
    }
    expect(Math.max(...sent.map(({ bytes }) => bytes))).toBeLessThan(500)
    expect(desk.texts('laptop')).toEqual(['one'])
  })

  it('hold no half of a key where a name or a question is cut', async () => {
    const [desk, laptop] = await pair(), [, key] = KEYS.find(([name]) => name === 'Notion')!, half = key.slice(8, 20)
    // Each moves the cut by some letters of the key.
    laptop.stand(...Array.from({ length: 9 }, (_, by) => {
      const text = `${'.'.repeat(by * 5)} ${`${key} `.repeat(500)}`
      return row(`agent-${by}`, { name: text, startedBy: text, question: { id: `q${by}`, text, options: [text] } })
    }))
    await pass(GATHER_MS)
    expect(sent.length).toBeGreaterThan(0)
    const told = JSON.stringify([...sent.map(({ said }) => body(said)), desk.words.states('laptop')])
    expect(desk.words.states('laptop')).toHaveLength(9)
    expect(told).toContain('[secret]')
    expect(told).not.toContain(half)
  })

  it('go to nobody where no Pro was, and no request is made among computers that never had one', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    for (const one of [desk, laptop]) { one.words.listed(); one.say('agent-a', 'one'); one.stand(row('agent-a')) }
    await pass(3 * DAY)
    expect(sent).toEqual([])
    expect(desk.turns).toEqual([])
  })

  it('go both ways where both had a Pro, and to a third', async () => {
    const [desk, laptop] = await pair(), mini = new Computer('mini')
    await laptop.plug(); await mini.plug()
    desk.say('agent-a', 'd1'); laptop.say('agent-a', 'l1'); mini.say('agent-a', 'm1')
    await pass(GATHER_MS)
    desk.say('agent-b', 'd2'); laptop.say('agent-b', 'l2')
    await pass(GATHER_MS)
    same(desk, laptop, mini); same(laptop, desk, mini); same(mini, desk, laptop)
    expect(mini.texts('desk')).toEqual(['d1', 'd2'])
  })

  it('of a day off come when it is back, and what was there is not sent again', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'before')
    await pass(GATHER_MS)
    desk.isOn = false
    laptop.words.stop()
    laptop.words = laptop.start(); laptop.words.listed()
    for (let i = 0; i < 40; i++) { laptop.say(`agent-${i % 7}`, `while it was off ${i}`); await pass(DAY / 40) }
    expect(desk.texts('laptop')).toEqual(['before'])
    desk.isOn = true
    sent = []
    laptop.words.back('desk')
    await quiet()
    same(laptop, desk)
    expect(desk.texts('laptop')).toHaveLength(41)
    expect(sent.flatMap(({ said }) => Object.values(body(said).words ?? {}).flat()).map(({ text }) => text)).not.toContain('before')
  })

  it('that are more than a page come in pages in the order of their numbers, each small enough for the relay', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    for (let i = 0; i < 1_600; i++) laptop.write(`agent-${i % 13}`, [`${i} ${drawn(i, 300)}`])
    await desk.plug()
    same(laptop, desk)
    expect(desk.texts('laptop')).toHaveLength(1_600)
    const pages = sent.map(({ answer }) => answer).filter((one) => one?.words)
    expect(pages.length).toBeGreaterThan(5)
    let until = 0
    for (const page of pages) {
      const numbers = Object.values(body(page).words!).flat().map(({ n }) => n)
      expect(page!.words!.from).toBe(until)
      expect(Math.min(...numbers)).toBeGreaterThan(until)
      expect(Math.max(...numbers)).toBe(until = page!.words!.to)
      expect(page!.pack!.length).toBeLessThanOrEqual(PACK_BYTES)
    }
    // Sealed it is a third more, and the relay takes 256 KB from a computer.
    expect(Math.max(...sent.map(({ bytes }) => bytes)) * 4 / 3).toBeLessThan(250 * 1024)
  }, 60_000)

  it('come once where an answer is lost after they were taken, or a request before', async () => {
    for (const isTaken of [true, false]) {
      const [desk, laptop] = await pair()
      laptop.say('agent-a', 'one', 'two')
      fault = async (_, deliver) => { fault = null; if (isTaken) await deliver(); throw new Error('notice_post timed out') }
      await pass(GATHER_MS)
      expect(desk.texts('laptop')).toEqual(isTaken ? ['one', 'two'] : [])
      laptop.say('agent-a', 'three')
      await pass(RETRY_MS + GATHER_MS)
      expect(desk.texts('laptop')).toEqual(['one', 'two', 'three'])
      for (const one of net) one.words.stop()
      for (const { folder } of net) rmSync(folder, { recursive: true, force: true })
      net = []
    }
  })

  it('come whole and once with both computers starting again at any request, lost on its way there or back', async () => {
    // Three pages each way, in four requests: one with nothing yet, one with states and words, two with words alone.
    const COUNT = 100, texts = Array.from({ length: COUNT }, (_, i) => `${i} ${drawn(i, 900)}`)
    let requests = Infinity
    for (let at = 1; at <= requests; at++) for (const isTaken of [true, false]) {
      net = []; sent = []; cut = new Set(['desklaptop'])
      const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
      await desk.plug(); await laptop.plug()
      for (const [i, text] of texts.entries()) { desk.write(`agent-${i % 3}`, [`d${text}`]); laptop.write(`agent-${i % 4}`, [`l${text}`]) }
      cut.clear(); sent = []
      fault = async (request, deliver) => {
        if (request !== at) return
        if (isTaken) await deliver()
        desk.words.stop(); laptop.words.stop()
        throw new Error('notice_post timed out')
      }
      desk.words.back('laptop')
      await quiet()
      if (at > sent.length) { requests = sent.length; break }
      desk.restart()
      laptop.restart()
      laptop.say('agent-0', 'after'); desk.say('agent-9', 'after')
      await pass(GATHER_MS + RETRY_MS)
      same(desk, laptop); same(laptop, desk)
      expect(laptop.texts('desk')).toHaveLength(COUNT + 1)
      for (const one of net) { one.words.stop(); rmSync(one.folder, { recursive: true, force: true }) }
    }
    expect(requests).toBeGreaterThan(3)
    expect(requests).toBeLessThan(20)
  }, 120_000)

  it('come whole and once with the one that takes them killed before and after each of its writes', async () => {
    // Three files, each on the disk, and `words.json` as the count begins and once all is there.
    for (const [step, writes] of [['take', 3], ['keep', 3], ['words.json', 2]] as const) for (const isDone of [true, false]) for (let at = 1; at <= writes + 1; at++) {
      net = []
      const [desk, laptop] = await pair()
      laptop.write('agent-a', ['a1', 'a2']); laptop.write('agent-b', ['b1']); laptop.write('agent-c', ['c1']); laptop.write('agent-a', ['a3'])
      const isFile = step === 'words.json', on = (isFile ? Words.prototype : Kept.prototype) as unknown as Record<string, (...args: unknown[]) => unknown>
      const method = isFile ? 'keep' : step, real = on[method]!
      let calls = 0
      const spy = vi.spyOn(on, method).mockImplementation(function (this: unknown, ...args: unknown[]) {
        const isHere = isFile ? this === desk.words : args[0] === 'laptop' && (this as Kept).folder === join(desk.folder, 'events')
        if (!isHere || ++calls !== at) return real.apply(this, args)
        const done = isDone ? real.apply(this, args) : undefined
        desk.words.stop()
        if (step === 'take') throw new Error('killed')
        return Promise.resolve(done).then(() => { throw new Error('killed') })
      })
      laptop.words.wrote('words')
      await pass(GATHER_MS)
      spy.mockRestore()
      // It was killed at each of them, and there are no more.
      expect([step, at, calls >= at]).toEqual([step, at, at <= writes])
      desk.restart()
      laptop.say('agent-b', 'b2')
      await pass(GATHER_MS + RETRY_MS)
      same(laptop, desk)
      expect(desk.texts('laptop')).toHaveLength(6)
      for (const one of net) { one.words.stop(); rmSync(one.folder, { recursive: true, force: true }) }
    }
  }, 60_000)

  it('are not written twice where how far they are had was lost with the power', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'one')
    await pass(GATHER_MS)
    const file = join(desk.folder, 'words.json'), before = join(root, 'before.json')
    copyFileSync(file, before)
    laptop.say('agent-a', 'two'); laptop.say('agent-b', 'three')
    await pass(GATHER_MS)
    desk.words.stop()
    copyFileSync(before, file)
    desk.restart()
    await quiet()
    same(laptop, desk)
    desk.words.stop()
    rmSync(file)
    desk.restart()
    await quiet()
    same(laptop, desk)
    expect(desk.texts('laptop')).toEqual(['one', 'two', 'three'])
  })

  it('are on the disk before they are given, and before it is told that they are had', async () => {
    const [desk, laptop] = await pair()
    const order: string[] = [], real = Kept.prototype.keep
    vi.spyOn(Kept.prototype, 'keep').mockImplementation(async function (this: Kept, machine, agents) {
      await real.call(this, machine, agents)
      const had = (JSON.parse(readFileSync(join(desk.folder, 'words.json'), 'utf8')) as { had: { laptop?: { n: number } } }).had.laptop
      order.push(`${this.folder.startsWith(desk.folder) ? 'taker' : 'giver'} ${agents.join()} ${had?.n ? 'told' : 'untold'} ${sent.length}`)
    })
    laptop.say('agent-a', 'one')
    await pass(GATHER_MS)
    expect(order).toEqual(['giver agent-a untold 0', 'taker agent-a untold 1'])
  })
})

describe('Listen writes while its words are read', () => {
  it('and a number is never passed by: neither what comes before the newest is found, nor after', async () => {
    const [desk, laptop] = await pair()
    laptop.write('agent-a', ['a1']); laptop.write('agent-b', ['b1'])
    const newest = Kept.prototype.newest, marks = Kept.prototype.marks
    // The first file was looked at, then both grow, and the second is looked at.
    vi.spyOn(Kept.prototype, 'newest').mockImplementationOnce(function (this: Kept, machine) {
      // Its files are looked at one after the other.
      const early = newest.call(this, machine)
      laptop.write('agent-a', ['a2']); laptop.write('agent-b', ['b2']); laptop.write('agent-new', ['n1']); laptop.write('agent-b', ['b3'])
      return new Map([['agent-a', early.get('agent-a')!], ['agent-b', newest.call(this, machine).get('agent-b')!]])
    })
    vi.spyOn(Kept.prototype, 'marks').mockImplementationOnce(function (this: Kept, machine, agent) {
      // And on, as the files are read.
      laptop.write('agent-a', ['a3']); laptop.write('agent-b', ['b4'])
      return marks.call(this, machine, agent)
    })
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    const first = Object.values(body(sent[0]!.said).words!).flat().map(({ text }) => text).sort()
    expect(first).toEqual(['a1', 'a2', 'b1', 'b2', 'b3', 'n1'])
    same(laptop, desk)
    expect(desk.texts('laptop')).toEqual(['a1', 'b1', 'a2', 'b2', 'n1', 'b3', 'a3', 'b4'])
  })

  it('and half a line is none: its number may be another message\'s once Listen starts again', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'one')
    const path = join(laptop.folder, 'events', 'laptop', 'agent-a.jsonl'), n = laptop.has('laptop')['agent-a']![0]!.n
    // All of it but the end of the line.
    appendFileSync(path, JSON.stringify({ n: n + 1, at: new Date(NOW).toISOString(), from: 'agent', text: 'cut' }))
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual(['one'])
    new Kept(laptop.folder).append('laptop', 'agent-a', [{ at: new Date(NOW).toISOString(), from: 'agent', text: 'two' }])
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    expect(desk.has('laptop')['agent-a']!.map((one) => [one.n - n, one.text])).toEqual([[0, 'one'], [1, 'two']])
  })

  it('and takes out what is old meanwhile: the page is put together again', async () => {
    const [desk, laptop] = await pair(), marks = Kept.prototype.marks
    laptop.write('agent-a', ['of last month'], { at: new Date(NOW - 40 * DAY).toISOString() }); laptop.write('agent-a', ['one', 'two'])
    let pruned: Promise<void> | undefined
    vi.spyOn(Kept.prototype, 'marks').mockImplementationOnce(function* (this: Kept, machine, agent) {
      yield* marks.call(this, machine, agent)
      pruned = new Kept(laptop.folder).prune(NOW)
    })
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    await pruned
    await pass(RETRY_MS)
    expect(desk.texts('laptop')).toEqual(['one', 'two'])
    expect(laptop.lines).toEqual(['[chief] words: an exchange with a computer failed (MOVED)'])
  })

  it('by numbers of each agent\'s own, as it was before 2027: a page never ends among those that share one', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')], old = new Kept(laptop.folder)
    for (let agent = 0; agent < 9; agent++) old.append('laptop', `agent-${agent}`, Array.from({ length: 40 }, (_, i) => ({ at: new Date(NOW - DAY + i).toISOString(), from: 'agent' as const, text: `${agent} ${i} ${drawn(agent * 40 + i, 900)}` })))
    await desk.plug()
    same(laptop, desk)
    expect(desk.texts('laptop')).toHaveLength(360)
    expect(sent.length).toBeGreaterThan(4)
  }, 30_000)
})

describe('lines that were not the person\'s', () => {
  const person = { from: 'person' } as const, PROGRAM = { from: 'other', program: true }
  const numbers = (computer: Computer, agent = 'agent-a'): number[] => computer.has('laptop')[agent]!.map(({ n }) => n)
  const tells = (laptop: Computer, b: number[]): void => {
    laptop.write('agent-a', ['three'], { ...PROGRAM, b } as Partial<KeptLine>)
    laptop.words.wrote('words')
  }

  it('are put right there too, whether they come in one page or came before, and its followers hear which', async () => {
    const [desk, laptop] = await pair()
    laptop.write('agent-a', ['one', 'two'], person)
    const both = laptop.listen.read('laptop', 'agent-a').map(({ n }) => n)
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    expect(desk.has('laptop')['agent-a']!.map(({ from }) => from)).toEqual(['person', 'person'])
    tells(laptop, both)
    await pass(GATHER_MS)
    expect(desk.has('laptop')['agent-a']).toMatchObject([PROGRAM, PROGRAM, PROGRAM])
    expect(desk.tookBack).toEqual([both])
    same(laptop, desk)
    const late = new Computer('mini')
    await late.plug()
    await pass(MINUTE)
    same(laptop, late)
    expect(late.has('laptop')['agent-a']).toMatchObject([PROGRAM, PROGRAM, PROGRAM])
  })

  it('are once where the page comes twice, and numbers that are not there are passed over', async () => {
    const [desk, laptop] = await pair()
    laptop.write('agent-a', ['one', 'two'], person)
    const both = laptop.listen.read('laptop', 'agent-a').map(({ n }) => n)
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    fault = async (_, deliver) => { fault = null; await deliver() }
    tells(laptop, [both[0]! - 7, ...both])
    await pass(MINUTE)
    expect(desk.has('laptop')['agent-a']).toMatchObject([PROGRAM, PROGRAM, PROGRAM])
    expect(numbers(desk)).toHaveLength(3)
    expect(desk.tookBack).toEqual([both])
    same(laptop, desk)
  })

  it('are told of once where how far it has them can\'t be written down at first', async () => {
    const [desk, laptop] = await pair()
    laptop.write('agent-a', ['one', 'two'], person)
    const both = laptop.listen.read('laptop', 'agent-a').map(({ n }) => n)
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    const saving = vi.spyOn(Words.prototype as unknown as { keep(): Promise<void> }, 'keep').mockRejectedValueOnce(Object.assign(new Error('held'), { code: 'EBUSY' }))
    tells(laptop, both)
    await pass(GATHER_MS)
    expect(saving).toHaveBeenCalled()
    await pass(MINUTE, RETRY_MS)
    expect(desk.has('laptop')['agent-a']).toMatchObject([PROGRAM, PROGRAM, PROGRAM])
    expect(desk.tookBack).toEqual([both])
    same(laptop, desk)
  })

  it.each<[string, (both: number[]) => unknown]>([
    ['more than 20', (both) => [...both, ...Array.from({ length: 19 }, (_, i) => i + 1)]], ['one that is no number', ([one]) => [one, 'x']],
    ['its own number', ([one, two]) => [one, two! + 1]], ['a later one', ([one, two]) => [one, two! + 50]], ['no list', () => 7],
  ])('are left as they are by a line that names %s, and it is taken', async (_, b) => {
    const [desk, laptop] = await pair()
    laptop.write('agent-a', ['one', 'two'], person)
    const both = laptop.listen.read('laptop', 'agent-a').map(({ n }) => n)
    laptop.write('agent-a', ['three'], PROGRAM as Partial<KeptLine>)
    // As no Listen writes it.
    const file = laptop.file('laptop', 'agent-a')
    writeFileSync(file, readFileSync(file, 'utf8').replace('"from":"other"', `"from":"other","b":${JSON.stringify(b(both))}`))
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    expect(desk.has('laptop')['agent-a']!.map(({ from, text }) => `${from}: ${text}`)).toEqual(['person: one', 'person: two', 'other: three'])
    expect(desk.tookBack).toEqual([])
  })

  it('have none lost where they are put right between being found and being given', async () => {
    const [desk, laptop] = await pair(), long = 'Look at the shed and its doors. '.repeat(20)
    laptop.write('agent-a', [long], person)
    const [n] = laptop.listen.read('laptop', 'agent-a').map((one) => one.n)
    laptop.write('agent-a', ['two'], PROGRAM as Partial<KeptLine>)
    const lines = Kept.prototype.lines
    const reading = vi.spyOn(Kept.prototype, 'lines').mockImplementationOnce(function (this: Kept, ...asked) {
      reading.mockRestore()
      laptop.write('agent-a', ['three'], { ...PROGRAM, b: [n!] } as Partial<KeptLine>)
      return lines.apply(this, asked)
    })
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    await pass(RETRY_MS)
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    expect(desk.has('laptop')['agent-a']).toMatchObject([PROGRAM, PROGRAM, PROGRAM])
    same(laptop, desk)
  })
})

describe('a computer far behind', () => {
  it('gets the last 7 days, and what is left out is counted once', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    for (let day = 20; day >= 0; day--) laptop.write(`agent-${day % 2}`, Array.from({ length: 50 }, (_, i) => `day ${day} ${drawn(day * 50 + i, 200)}`), { at: new Date(NOW - day * DAY).toISOString() })
    await desk.plug()
    const texts = desk.texts('laptop')
    expect(texts).toHaveLength(8 * 50)
    expect(texts[0]).toMatch(/^day 7 /)
    expect(laptop.lines).toEqual([expect.stringMatching(/^\[chief\] words: \d+ or more are too old or too many for a computer that was far behind$/)])
  }, 30_000)

  it('gets 16 MB of them at most, the newest, oldest first', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')], text = 'the garden gate is painted green and the tap still drips '.repeat(130)
    laptop.write('agent-a', Array.from({ length: 2_600 }, (_, i) => `${i} ${text}`))
    await desk.plug()
    const texts = desk.texts('laptop'), bytes = readFileSync(join(desk.folder, 'events', 'laptop', 'agent-a.jsonl')).length
    expect(bytes).toBeLessThanOrEqual(BEHIND_BYTES)
    expect(bytes).toBeGreaterThan(BEHIND_BYTES * 0.98)
    expect(texts.at(-1)).toMatch(/^2599 /)
    expect(laptop.lines).toEqual([expect.stringMatching(/^\[chief\] words: \d+ or more are too old or too many for a computer that was far behind$/)])
  }, 60_000)

  it('is not one that lacks a little: an old conversation taken up again is given whole', async () => {
    const [desk, laptop] = await pair()
    laptop.write('agent-a', ['from last month'], { at: new Date(NOW - 25 * DAY).toISOString() })
    laptop.say('agent-a', 'and on')
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual(['from last month', 'and on'])
  })
})

describe('what another computer gives', () => {
  const heard = (computer: Computer, from: string, payload: object): Promise<Record<string, unknown>> => computer.words.heard(from, { v: 1, t: new Date(NOW).toISOString(), pro: {}, told: 0, ...payload })
  const packed = (value: unknown): string => gzipSync(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64')
  const message = (n: number, more: object = {}): object => ({ n, at: new Date(NOW).toISOString(), from: 'agent', text: `text ${n}`, ...more })

  it('is written under the computer it came from, whatever it names, and its agents\' ids are names of files alone', async () => {
    const [desk] = await pair()
    const answer = await heard(desk, 'laptop', { machine: 'desk', words: { run: 'run-x', from: 0, to: 9, newest: 9 }, pack: packed({ machine: 'desk', words: { 'agent-a': [message(1, { machine: 'desk' })], '../desk/agent-a': [message(2)], '': [message(3)], 'a/b': [message(4)] } }) })
    expect(answer).toMatchObject({ chief: { words: { have: { n: 9 } } } })
    expect(readdirSync(join(desk.folder, 'events'))).toEqual(['laptop'])
    expect(desk.has('laptop')).toEqual({ 'agent-a': [message(1)] })
    expect(desk.lines).toEqual(['[chief] words: 3 from another computer are no messages'])
    // Nor may it say that it is this one, or be none.
    for (const from of ['desk', '../desk', '']) expect(await heard(desk, from, { words: { run: 'run-x', from: 0, to: 9, newest: 9 }, pack: packed({ words: { x: [message(1)] } }) })).toEqual({ error: 'BAD_REQUEST' })
    expect(readdirSync(join(desk.folder, 'events'))).toEqual(['laptop'])
  })

  it('is taken message by message, and one that is none is left out', async () => {
    const [desk] = await pair(), at = new Date(NOW).toISOString()
    await heard(desk, 'laptop', { words: { run: 'run-x', from: 0, to: 20, newest: 20 }, pack: packed({ words: { 'agent-a': [
      message(5, { at: '2026-12-30T03:00:00Z', cut: true, update: 'yes', place: 'SECRET', aside: true }), message(3), message(4, { onScreen: true }), message(12, { from: 'person', onScreen: true }), message(13, { onScreen: 'yes' }), message(21), message(-1), message(1.5), message(6, { at: 'today' }), message(7, { from: 'root' }),
      message(8, { text: 'x'.repeat(8_201) }), message(9, { text: '' }), message(10, { text: 4 }), null, 'x', message(11, { text: 'x'.repeat(8_003) }),
    ], 'agent-b': 'none' } }) })
    expect(desk.has('laptop')).toEqual({ 'agent-a': [message(3), message(4, { onScreen: true }), { n: 5, at, from: 'agent', text: 'text 5', cut: true }, message(11, { text: 'x'.repeat(8_003) }), message(12, { from: 'person' }), message(13)] })
    expect(readFileSync(join(desk.folder, 'events', 'laptop', 'agent-a.jsonl'), 'utf8')).not.toMatch(/SECRET|onScreen|update/)
  })

  it('is not taken when it opens to too much, is too much, or is nothing at all', async () => {
    const [desk] = await pair()
    for (const pack of [packed(`"${'a'.repeat(64 * 1024 * 1024)}"`), packed({ words: { 'agent-a': Array.from({ length: 20_000 }, (_, i) => ({ n: i })) } }), packed({ states: Array.from({ length: 2_001 }, () => 1) }), packed('{"words":'), 'AAAA']) {
      expect(await heard(desk, 'laptop', { words: { run: 'run-x', from: 0, to: 9, newest: 9 }, pack })).toEqual({ error: 'NOT_TAKEN' })
    }
    expect(desk.has('laptop')).toEqual({})
    // Said once until something is taken again.
    expect(desk.lines).toHaveLength(1)
    // A number near the end of what counts exactly would leave Listen none.
    expect(await heard(desk, 'laptop', { words: { run: 'run-x', from: 0, to: 2 ** 53 - 1, newest: 2 ** 53 - 1 }, pack: packed({ words: { 'agent-a': [message(2 ** 53 - 1)] } }) })).toMatchObject({ chief: { words: { have: { n: 0 } } } })
    expect(desk.has('laptop')).toEqual({})
  })

  it('is refused in a shape this version does not know, and nothing is made of it', async () => {
    const [desk] = await pair()
    for (const payload of [null, 5, [], {}, { v: 2, t: new Date(NOW).toISOString() }, { v: 1 }]) expect(await desk.words.heard('laptop', payload)).toEqual({ error: 'BAD_REQUEST' })
  })

  it('is not taken past a gap: it says how far it has them, and is given the rest', async () => {
    const [desk] = await pair()
    expect(await heard(desk, 'laptop', { words: { run: 'run-x', from: 5, to: 9, newest: 9 }, pack: packed({ words: { 'agent-a': [message(6)] } }) })).toMatchObject({ chief: { words: { have: { n: 0 } } } })
    expect(desk.has('laptop')).toEqual({})
    await heard(desk, 'laptop', { words: { run: 'run-x', from: 0, to: 7, newest: 7 }, pack: packed({ words: { 'agent-a': [message(6)] } }) })
    // One made for before that overlaps it.
    await heard(desk, 'laptop', { words: { run: 'run-x', from: 2, to: 9, newest: 9 }, pack: packed({ words: { 'agent-a': [message(6), message(8)] } }) })
    expect(desk.has('laptop')).toEqual({ 'agent-a': [message(6), message(8)] })
  })

  it('leaves old command lines out of a replay and never takes one from a peer', async () => {
    const [desk, laptop] = await pair()
    laptop.write('docs', ['command details'], { from: 'tool' as 'agent' })
    laptop.say('docs', 'all done')
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual(['all done'])
    expect(JSON.stringify(sent.flatMap((one) => [body(one.said), body(one.answer)]))).not.toContain('command details')
    await heard(desk, 'outside', { words: { run: 'run-1', from: 0, to: 2, newest: 2 }, pack: packed({ words: { docs: [message(1, { from: 'tool' }), message(2)] } }) })
    expect(desk.texts('outside')).toEqual(['text 2'])
  })

  it('has the words of what one in another app asks, with no key, as nothing said can answer it', () => {
    const asks = { id: 'p1', text: `Is it ${KEYS[0]![1]}?`, options: ['Red'], isLeave: true as const }
    expect(rowIn(row('agent-a', { state: 'asking', app: 'iTerm', question: asks }), Infinity)?.question).toEqual({ id: 'p1', text: 'Is it [secret]?', options: ['Red'], isLeave: true })
    expect(rowIn(row('agent-a', { state: 'asking', question: asks }), Infinity)?.question).toEqual({ id: 'p1', text: LEAVE, options: [], isLeave: true })
  })

  it('keeps a permission question but never sends the command or the options of an old screen', async () => {
    const [desk, laptop] = await pair()
    const question = { id: 'p1', text: 'old command details', options: ['old command option'], isLeave: true as const }
    laptop.stand(row('docs', { state: 'asking', question }))
    await quiet()
    expect(desk.words.states('laptop')[0]?.question).toEqual({ id: 'p1', text: 'It waits for leave to run a command.', options: [], isLeave: true })
    expect(JSON.stringify(sent.flatMap((one) => [body(one.said), body(one.answer)]))).not.toContain('old command')
  })

  it('sends account changes alone, and clears them, only to a computer with a Pro', async () => {
    const [desk, laptop] = await pair()
    laptop.accounts = [{ name: 'Work', engine: 'Codex', limits: [{ window: 'week', used: 40, at: new Date(NOW).toISOString() }] }]
    laptop.words.wrote('states')
    await quiet()
    expect(desk.words.accounts('laptop')).toEqual(laptop.accounts)
    expect(laptop.words.accounts('desk')).toEqual([])
    laptop.accounts = []
    laptop.words.wrote('states')
    await quiet()
    expect(desk.words.accounts('laptop')).toEqual([])
  })

  it('is masked again: the other may run an older mask', async () => {
    const [desk] = await pair(), key = `ghp_${'a1B2c3D4e5F6'.repeat(3)}`
    await heard(desk, 'laptop', {
      words: { run: 'run-x', from: 0, to: 9, newest: 9 }, states: { on: '0123456789abcdef', rev: 3 },
      pack: packed({ words: { 'agent-a': [message(1, { text: `the key is ${key}` })] }, states: [row('agent-a', { state: 'asking', name: `use ${key}`, question: { id: 'q', text: `Use ${key}?`, options: [`Yes, ${key}`] } })] }),
    })
    expect(JSON.stringify([desk.has('laptop'), desk.words.states('laptop')])).not.toContain(key)
    expect(desk.words.states('laptop')[0]!.question!.options).toHaveLength(1)
  })

  it('is not wanted, nor taken, where no Pro was', async () => {
    const [, laptop] = await pair()
    const answer = await heard(laptop, 'desk', { words: { run: 'run-x', from: 0, to: 9, newest: 9 }, states: { on: '0123456789abcdef', rev: 3 }, pack: packed({ words: { 'agent-a': [message(1)] }, states: [row('agent-a')] }) })
    expect((answer.chief as { words: object }).words).not.toHaveProperty('have')
    expect([laptop.has('desk'), laptop.words.states('desk')]).toEqual([{}, []])
  })
})

describe('a Pro that has gone', () => {
  it('ends it after 7 days while all runs: nothing more is asked or given, and a new one begins it again', async () => {
    const [desk, laptop] = await pair()
    await pass(6 * DAY)
    laptop.say('agent-a', 'on the sixth day')
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual(['on the sixth day'])
    await pass(DAY + 2 * MINUTE)
    expect([desk.turns, laptop.turns]).toEqual([[true, false], [true, false]])
    sent = []
    laptop.say('agent-a', 'on the eighth')
    laptop.stand(row('agent-a'))
    await pass(3 * DAY)
    expect(sent).toEqual([])
    await desk.plug()
    expect(desk.texts('laptop')).toEqual(['on the sixth day', 'on the eighth'])
    expect(laptop.turns).toEqual([true, false, true])
  })

  it('goes on for a computer that only hears of it from a third', async () => {
    const [desk, laptop] = await pair(), mini = new Computer('mini')
    desk.isOn = false
    // The mini starts, and asks nobody, as it knows of no Pro; the laptop hears that it is there.
    mini.words.listed()
    laptop.words.back('mini')
    await quiet()
    expect(mini.turns).toEqual([true])
    mini.say('agent-a', 'one')
    desk.isOn = true
    mini.words.back('desk')
    await pass(GATHER_MS)
    expect(desk.texts('mini')).toEqual(['one'])
  })
})

describe('how the agents stand', () => {
  it('is told at once, first all of them and then what changed or went', async () => {
    const [desk, laptop] = await pair()
    laptop.rows = [row('agent-a'), row('agent-b')]
    laptop.words.wrote('states')
    await quiet()
    expect(desk.words.states('laptop')).toEqual([row('agent-a'), row('agent-b')])
    sent = []
    const question = { id: 'q1', text: 'Paint the gate?', options: ['Yes', 'No'] }
    laptop.say('agent-a', 'the words of the same moment')
    laptop.stand(row('agent-a', { state: 'asking', question, background: { count: 2, waits: true }, startedBy: 'Fern' }), row('agent-b'))
    await quiet()
    expect(desk.words.states('laptop')).toEqual([row('agent-a', { state: 'asking', question, background: { count: 2, waits: true }, startedBy: 'Fern' }), row('agent-b')])
    expect(desk.texts('laptop')).toEqual(['the words of the same moment'])
    expect(body(sent[0]!.said).states).toHaveLength(1)
    laptop.stand(row('agent-b'))
    await pass(GATHER_MS)
    expect(sent).toHaveLength(2)
    expect(body(sent[1]!.said)).toEqual({ gone: ['agent-a'] })
    expect(desk.words.states('laptop')).toEqual([row('agent-b')])
  })

  it('has a change that comes during a request in the next one, and one request at a time', async () => {
    const [desk, laptop] = await pair()
    laptop.rows = [row('agent-a')]
    laptop.words.wrote('states')
    await quiet()
    sent = []
    let atOnce = 0, most = 0
    fault = async () => {
      most = Math.max(most, ++atOnce)
      if (sent.length === 1) for (const state of ['asking', 'working', 'failed'] as const) laptop.stand(row('agent-a', { state }))
      await new Promise((next) => setImmediate(next))
      atOnce--
    }
    laptop.stand(row('agent-a', { state: 'working' }))
    await quiet()
    expect(desk.words.states('laptop')[0]!.state).toBe('failed')
    expect([sent.length, most]).toEqual([2, 1])
  })

  it('is told whole again after either starts anew', async () => {
    const [desk, laptop] = await pair()
    laptop.stand(row('agent-a'), row('agent-b'))
    await quiet()
    laptop.words.stop()
    laptop.rows = [row('agent-b', { state: 'working' })]
    laptop.restart()
    await quiet()
    expect(desk.words.states('laptop')).toEqual([row('agent-b', { state: 'working' })])
    desk.restart()
    await quiet()
    expect(desk.words.states('laptop')).toEqual([row('agent-b', { state: 'working' })])
  })

  it('says that leave is asked for, and which conversation the agent is in, where that is an id', async () => {
    const [desk, laptop] = await pair(), question = { id: 'p1', text: 'It waits for leave to run a command.', options: [], isLeave: true as const }
    laptop.stand(row('agent-a', { state: 'asking', question, conversation: '0f3c-11' }), row('agent-b', { conversation: '/SECRET/talk' }), row('agent-c', { question: { ...question, isLeave: 'yes' } } as object))
    await quiet()
    expect(desk.words.states('laptop')).toEqual([row('agent-a', { state: 'asking', question, conversation: '0f3c-11' }), row('agent-b'), row('agent-c', { question: { id: 'p1', text: question.text, options: [] } })])
  })

  it('says which app an agent outside Harness is in, by its name: no path, no key and no longer than one, on giving and on taking', async () => {
    const [desk, laptop] = await pair(), key = ['sk-', 'ant-api03-', 'Zq7Lm2Xv9Rt4Bn6Wk1Pc8Yd3Hf5Gj0Sa'].join('')
    const apps = [row('agent-a', { app: 'VS Code' }), row('agent-b', { app: '/SECRET/iTerm' }), row('agent-c', { app: 7 } as object), row('agent-d', { app: '' }), row('agent-e', { app: `x ${key}` }), row('agent-f', { app: 'n'.repeat(900) })]
    laptop.stand(...apps)
    await quiet()
    expect(JSON.stringify(sent.map(({ said }) => body(said)))).not.toMatch(new RegExp(`SECRET|${key}`))
    // One that sends it as it is.
    await desk.words.heard('mini', { v: 1, t: new Date(NOW).toISOString(), pro: {}, told: 0, states: { on: '0123456789abcdef', rev: 1 }, pack: gzipSync(JSON.stringify({ states: apps })).toString('base64') })
    for (const machine of ['laptop', 'mini']) {
      const rows = desk.words.states(machine)
      expect(rows.slice(0, 4)).toEqual([row('agent-a', { app: 'VS Code' }), row('agent-b'), row('agent-c'), row('agent-d')])
      expect(rows[4]!.app).toMatch(/^x /)
      expect([rows[4]!.app!.includes(key), rows[5]!.app!.length]).toEqual([false, 200])
    }
  })

  it('leaves its computer with no path, and with nothing the others do not know', async () => {
    const [desk, laptop] = await pair()
    laptop.stand(row('agent-a', { folder: '/Users/SECRET/garden', path: '/SECRET' } as object), row('agent-w', { folder: 'C:\\SECRET\\garden\\' }))
    await quiet()
    expect(JSON.stringify(sent.map(({ said }) => body(said)))).not.toContain('SECRET')
    expect(desk.words.states('laptop').map(({ folder }) => folder)).toEqual(['garden', 'garden'])
    sent = []
    // What changed is nothing they are told.
    laptop.stand(row('agent-a', { folder: '/Users/SECRET/garden', path: '/SECRET/2' } as object), row('agent-w', { folder: 'C:\\SECRET\\garden\\' }))
    await quiet()
    expect(sent).toEqual([])
  })

  it('is bounded in number and length, and fits the relay with the words', async () => {
    const [desk, laptop] = await pair()
    for (let i = 0; i < 200; i++) laptop.write('agent-w', [drawn(i, 900)])
    // The long questions fill some pages; the others only count.
    const asks = (i: number): Partial<AgentRow> => ({ state: 'asking', question: { id: 'q', text: drawn(i, 3_000), options: Array.from({ length: 50 }, (_, o) => drawn(i * 50 + o, 200)) } })
    laptop.stand(...Array.from({ length: 700 }, (_, i) => row(`agent-${i}`, { name: 'n'.repeat(900), ...(i < 100 && asks(i)) })))
    await quiet()
    const rows = desk.words.states('laptop')
    expect(rows).toHaveLength(700)
    expect([rows[0]!.name.length, rows[0]!.question!.options.length]).toEqual([200, 20])
    expect(Math.max(...rows.map(({ question }) => question?.text.length ?? 0))).toBeLessThanOrEqual(8_000)
    expect(Math.max(...sent.map(({ bytes }) => bytes)) * 4 / 3).toBeLessThan(250 * 1024)
    same(laptop, desk)
  }, 60_000)

  it('stays known when hundreds came and went', async () => {
    const [desk, laptop] = await pair()
    for (let round = 0; round < 5; round++) {
      laptop.stand(row('agent-stays'), ...Array.from({ length: 300 }, (_, i) => row(`agent-${round}-${i}`)))
      await quiet()
    }
    laptop.stand(row('agent-stays'))
    await quiet()
    expect(desk.words.states('laptop')).toEqual([row('agent-stays')])
  }, 30_000)
})

describe('a break', () => {
  it('is tried again less and less often, said once, and at once when the computer is back', async () => {
    const [desk, laptop] = await pair()
    cut.add('desklaptop')
    laptop.say('agent-a', 'one')
    await pass(GATHER_MS)
    expect(sent).toHaveLength(1)
    await pass(7_000, 500)
    expect(sent).toHaveLength(4)
    await pass(60 * MINUTE, 10_000)
    expect(sent.length).toBeGreaterThan(55)
    expect(sent.length).toBeLessThan(75)
    expect(laptop.lines).toEqual(['[chief] words: an exchange with a computer failed (Error)'])
    cut.clear()
    laptop.words.back('desk')
    await quiet()
    expect(desk.texts('laptop')).toEqual(['one'])
    sent = []
    await pass(RETRY_MOST_MS)
    expect(sent.length).toBeLessThan(2)
  })

  it('asks nothing of one that is off, and does not wait for what was asked before it was back', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'one')
    const asked = vi.spyOn((laptop.words as unknown as { deps: WordsDeps }).deps, 'ask')
    asked.mockImplementationOnce(() => new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(GATHER_MS)
    await vi.waitFor(() => expect(asked).toHaveBeenCalled())
    laptop.words.back('desk')
    await quiet()
    expect(desk.texts('laptop')).toEqual(['one'])
    desk.isOn = false
    sent = []
    laptop.say('agent-a', 'two')
    await pass(3 * 60 * MINUTE)
    expect(sent.filter(({ from }) => from === 'laptop')).toEqual([])
  })

  // Both were installed in one minute: neither heard the other again, and nothing said so (2026-12-31).
  it('is there with one that could not answer yet as it began, without its coming back', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    laptop.write('agent-a', ['one'])
    laptop.isOld = true
    await desk.plug()
    expect(desk.words.machines()).toEqual([{ id: 'laptop', isOn: true, isHeard: false, isOld: true }])
    laptop.isOld = false
    await pass(MINUTE, 1_000)
    expect(desk.words.machines()).toEqual([{ id: 'laptop', isOn: true, isHeard: true, isOld: false }])
    expect(desk.texts('laptop')).toEqual(['one'])
    expect(laptop.turns).toEqual([true])
  })

  it('is asked less and less often of one with an old Harness, at once when it is next back, and that one is named as old', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    laptop.isOld = true
    await desk.plug()
    await pass(3 * 60 * MINUTE, MINUTE)
    const before = sent.length
    expect(before).toBeLessThan(20)
    await pass(24 * 60 * MINUTE, 10 * MINUTE)
    expect(sent.length - before).toBeLessThanOrEqual(25)
    expect(desk.words.machines()).toEqual([{ id: 'laptop', isOn: true, isHeard: false, isOld: true }])
    expect(desk.lines).toEqual(['[chief] words: a computer has a Harness too old for them'])
    laptop.isOld = false
    laptop.write('agent-a', ['one'])
    desk.words.back('laptop')
    await quiet()
    expect(desk.words.machines()).toEqual([{ id: 'laptop', isOn: true, isHeard: true, isOld: false }])
    expect(desk.texts('laptop')).toEqual(['one'])
  })

  it('of a full disk loses nothing: it comes again once there is room', async () => {
    const [desk, laptop] = await pair()
    const full = vi.spyOn(Kept.prototype, 'take').mockImplementation(() => { throw Object.assign(new Error('no space at SECRET'), { code: 'ENOSPC' }) })
    laptop.say('agent-a', 'one')
    await pass(GATHER_MS)
    expect(desk.lines).toEqual(['[chief] words: what another computer gave was not taken (ENOSPC)'])
    expect(laptop.lines).toEqual(['[chief] words: an exchange with a computer failed (NOT_TAKEN)'])
    full.mockRestore()
    await pass(RETRY_MOST_MS)
    expect(desk.texts('laptop')).toEqual(['one'])
  })

  it('by a clock set back a year changes nothing', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'one')
    await pass(GATHER_MS)
    laptop.skew = -365 * DAY
    laptop.say('agent-a', 'two')
    await pass(GATHER_MS)
    desk.skew = -365 * DAY
    laptop.say('agent-b', 'three')
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual(['one', 'two', 'three'])
    same(laptop, desk)
  })
})

describe('what is forgotten', () => {
  it('here of another computer\'s does not come again, also after a restart, and what is new does', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'a1'); laptop.say('agent-b', 'b1')
    await pass(GATHER_MS)
    await desk.words.forgot('laptop', 'agent-a')
    expect(desk.texts('laptop')).toEqual(['b1'])
    await desk.words.forgot('laptop')
    desk.restart()
    await quiet()
    expect(desk.texts('laptop')).toEqual([])
    laptop.say('agent-a', 'a2')
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual(['a2'])
  })

  it('of an agent deleted before it is known which computer this is, is not taken yet', async () => {
    const words = new Words({ folder: () => join(root, 'nobody'), self: () => '', computers: () => [], ask: async () => ({}), states: () => [], forgotten: () => undefined, changed: () => {}, turned: () => {}, log: () => {} })
    await expect(words.forgot('laptop', 'agent-a')).rejects.toThrow()
    words.stop()
  })

  it('of an agent deleted at its computer goes at the others too, also at one that was off, once, and nothing more is given under its id', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'a1'); laptop.say('agent-b', 'b1')
    await pass(GATHER_MS)
    desk.isOn = false
    laptop.say('agent-a', 'never told')
    await laptop.words.forgot('laptop', 'agent-a')
    laptop.restart()
    // Listen's file has it still, and tells of it at each start.
    const known = readFileSync(join(laptop.folder, 'words.json'), 'utf8')
    await pass(1_000)
    await laptop.words.forgot('laptop', 'agent-a')
    expect(readFileSync(join(laptop.folder, 'words.json'), 'utf8')).toBe(known)
    // Its file is still there: Listen has not come to it.
    laptop.say('agent-b', 'b2')
    await pass(DAY)
    desk.isOn = true
    laptop.words.back('desk')
    await quiet()
    expect(desk.texts('laptop')).toEqual(['b1', 'b2'])
    // A line that Listen wrote as it was deleted, or of a conversation that went on under its id.
    laptop.say('agent-a', 'a late line')
    await pass(GATHER_MS)
    laptop.say('agent-b', 'b3')
    await pass(GATHER_MS)
    laptop.restart(); desk.restart()
    await quiet()
    expect(desk.texts('laptop')).toEqual(['b1', 'b2', 'b3'])
    expect(sent.filter(({ said, answer }) => [said, answer].some((one) => body(one).purged))).toHaveLength(1)
    expect(JSON.stringify(sent.flatMap(({ said, answer }) => [body(said), body(answer)]))).not.toMatch(/never told|late line/)
  })

  it('by its age is the others\' alone here: Listen takes out this computer\'s own', async () => {
    const [desk, laptop] = await pair(), old = new Date(NOW - 28 * DAY).toISOString()
    desk.write('agent-mine', ['mine'], { at: old })
    laptop.write('agent-a', ['a1'], { at: old }); laptop.say('agent-a', 'a2')
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual(['a1', 'a2'])
    await pass(3 * DAY)
    laptop.say('agent-a', 'a3')
    // Looked at each hour, and done once a day has gone since the last: that one may have come to the files 2 s after its hour.
    await pass(DAY + AGAIN_MS)
    expect(desk.texts('laptop')).toEqual(['a2', 'a3'])
    expect(desk.texts('desk')).toEqual(['mine'])
  })
})

describe('hearing agents in other apps', () => {
  it('waits for the first telling, reaches a computer with no Pro once, and stops when Listen ends', async () => {
    const [desk, laptop] = await pair()
    expect([desk.apps, laptop.apps]).toEqual([[], []])
    laptop.words.readsApps()
    await quiet()
    expect(laptop.apps).toEqual([])
    desk.words.readsApps()
    desk.words.readsApps()
    await quiet()
    expect([desk.apps, laptop.apps]).toEqual([[true], [true]])
    laptop.restart()
    await quiet()
    expect(laptop.apps).toEqual([true, false, true])
    await pass(7 * DAY + MINUTE)
    expect([desk.apps, laptop.apps]).toEqual([[true, false], [true, false, true, false]])
    await desk.plug()
    expect([desk.apps.at(-1), laptop.apps.at(-1)]).toEqual([true, true])
  })

  it('does not carry the telling into another account or accept a late call from the former one', async () => {
    const desk = await new Computer('desk').plug()
    desk.words.readsApps()
    expect(desk.apps).toEqual([true])
    desk.folder = join(root, 'another')
    mkdirSync(desk.folder, { mode: 0o700 })
    desk.words.listed()
    desk.words.readsApps()
    await desk.plug()
    expect(desk.apps).toEqual([true, false])
    desk.words.readsApps()
    expect(desk.apps).toEqual([true, false, true])
    desk.isSignedIn = false
    desk.words.listed()
    expect(desk.apps).toEqual([true, false, true, false])
  })

  it('tells a computer that was away on its next exchange, and keeps the telling when words are forgotten', async () => {
    const [desk, laptop] = await pair()
    laptop.isOn = false
    desk.words.readsApps()
    await quiet()
    expect(laptop.apps).toEqual([])
    await desk.forget()
    desk.restart()
    laptop.isOn = true
    desk.words.back(laptop.id)
    await quiet()
    expect(laptop.apps).toEqual([true])
  })
})

describe('an account', () => {
  it('signed out is given and asked nothing, and one signed in later starts its own', async () => {
    const [desk, laptop] = await pair()
    laptop.stand(row('agent-a'))
    await quiet()
    desk.isSignedIn = false
    expect(await desk.words.heard('laptop', { v: 1, t: new Date(NOW).toISOString(), pro: {} })).toEqual({ error: 'NOT_READY' })
    laptop.say('agent-a', 'one')
    await pass(GATHER_MS)
    desk.isSignedIn = true
    await pass(RETRY_MOST_MS)
    expect(desk.texts('laptop')).toEqual(['one'])
  })
})

describe('everything forgotten', () => {
  it('holds at every computer, by words alone, and what is said after it goes on', async () => {
    const [desk, laptop] = await pair()
    await laptop.plug()
    desk.say('agent-d', 'd1'); laptop.say('agent-a', 'l1')
    await pass(GATHER_MS)
    laptop.write('agent-a', ['l2, never told'])
    await pass(MINUTE)
    await desk.forget()
    await quiet()
    // The words alone have it: the notes hear of it by themselves, with which of theirs go.
    expect([laptop.saved().carried!.mark, laptop.forgotten]).toEqual([desk.forgotten, undefined])
    expect([laptop.texts('desk'), desk.texts('laptop')]).toEqual([[], []])
    await pass(MINUTE)
    desk.say('agent-d', 'd2'); laptop.say('agent-a', 'l3')
    await pass(GATHER_MS)
    for (const one of net) one.restart()
    await quiet()
    expect([laptop.texts('desk'), desk.texts('laptop')]).toEqual([['d2'], ['l3']])
    expect(laptop.saved().carried!.mark).toBe(desk.forgotten)
  })

  it('holds with a computer that was off and has words it never sent, and others\' words', async () => {
    const [desk, laptop] = await pair(), mini = new Computer('mini')
    await mini.plug()
    laptop.say('agent-a', 'l1')
    await pass(GATHER_MS)
    mini.isOn = false
    mini.write('agent-m', ['m1, never told'])
    await pass(DAY)
    await desk.forget()
    await pass(DAY)
    mini.isOn = true
    mini.words.back('laptop'); mini.words.back('desk')
    await quiet()
    expect(mini.saved().carried!.mark).toBe(desk.forgotten)
    expect([desk.texts('mini'), mini.texts('laptop')]).toEqual([[], []])
    mini.say('agent-m', 'm2')
    await pass(GATHER_MS)
    expect(desk.texts('mini')).toEqual(['m2'])
  })

  it('holds where the notes were told of it first, at the giver or at the taker', async () => {
    for (const isGiver of [true, false]) {
      net = []
      const [desk, laptop] = await pair()
      laptop.write('agent-a', ['l1'])
      await pass(MINUTE)
      ;(isGiver ? laptop : desk).forgotten = new Date(Date.now()).toISOString()
      await pass(MINUTE)
      laptop.say('agent-a', 'l2')
      await pass(GATHER_MS)
      expect(desk.texts('laptop')).toEqual(['l2'])
      expect([desk, laptop].map((one) => one.saved().carried!.mark)).toEqual(Array(2).fill((isGiver ? laptop : desk).forgotten))
      for (const one of net) { one.words.stop(); rmSync(one.folder, { recursive: true, force: true }) }
    }
  })

  it('comes by the notes after the words had it: what was said since is had again, and nothing from before', async () => {
    for (const isRestarted of [false, true]) {
      net = []
      const [desk, laptop] = await pair()
      laptop.say('agent-a', 'l1'); laptop.say('agent-b', 'b1')
      await pass(GATHER_MS)
      await pass(MINUTE)
      laptop.forgotten = new Date(Date.now()).toISOString()
      await pass(MINUTE)
      laptop.write('agent-a', ['l2'])
      laptop.say('agent-a', 'l3')
      await pass(GATHER_MS)
      laptop.say('agent-b', 'b2')
      await pass(GATHER_MS)
      expect(desk.texts('laptop')).toEqual(['l2', 'l3', 'b2'])
      if (isRestarted) desk.restart()
      await quiet()
      // The book deletes the folder of words whole.
      await desk.forget(laptop.forgotten)
      await quiet()
      await pass(GATHER_MS + RETRY_MS)
      expect(desk.texts('laptop')).toEqual(['l2', 'l3', 'b2'])
      laptop.say('agent-a', 'l4')
      await pass(GATHER_MS)
      desk.restart()
      await quiet()
      expect(desk.texts('laptop')).toEqual(['l2', 'l3', 'b2', 'l4'])
      for (const one of net) { one.words.stop(); rmSync(one.folder, { recursive: true, force: true }) }
    }
  })

  it('is over with how far the others are had and with the time of the Pro written anew at once', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'l1')
    await pass(GATHER_MS)
    laptop.isOn = false
    const before = JSON.parse(readFileSync(join(desk.folder, 'words.json'), 'utf8')) as { had: object }
    await desk.forget()
    expect(JSON.parse(readFileSync(join(desk.folder, 'words.json'), 'utf8'))).toMatchObject({ had: before.had, carried: { mark: desk.forgotten } })
    expect(Object.keys(JSON.parse(readFileSync(join(desk.folder, 'pro.json'), 'utf8')) as object)).toEqual(['desk'])
    desk.restart()
    laptop.isOn = true
    desk.words.back('laptop')
    await quiet()
    expect(desk.texts('laptop')).toEqual([])
    expect(desk.turns.at(-1)).toBe(true)
  })

  it('as words are being taken is whole, and what comes after it is had', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'l1')
    await pass(GATHER_MS)
    let forgetting: Promise<void> | undefined
    const real = Kept.prototype.keep
    vi.spyOn(Kept.prototype, 'keep').mockImplementation(async function (this: Kept, ...args) {
      await real.apply(this, args)
      // Its words are written, and how far they are had is written next.
      if (this.folder.startsWith(desk.folder)) forgetting ??= desk.forget()
    })
    laptop.say('agent-a', 'l2')
    await pass(GATHER_MS)
    await forgetting
    expect(forgetting).toBeDefined()
    expect([desk.texts('laptop'), existsSync(join(desk.folder, 'pro.json'))]).toEqual([[], true])
    await pass(MINUTE)
    laptop.say('agent-a', 'l3')
    await pass(GATHER_MS + RETRY_MOST_MS)
    expect(desk.texts('laptop')).toEqual(['l3'])
  })

  it('by a clock that is ahead takes only what was there when it was heard', async () => {
    const [desk, laptop] = await pair()
    await laptop.plug()
    laptop.say('agent-a', 'l1'); desk.say('agent-d', 'd1')
    await pass(GATHER_MS)
    desk.forgotten = new Date(NOW + 365 * DAY).toISOString()
    await pass(MINUTE)
    laptop.words.back('desk')
    await quiet()
    expect(desk.texts('laptop')).toEqual([])
    await pass(MINUTE)
    laptop.say('agent-a', 'l2'); desk.say('agent-d', 'd2')
    await pass(GATHER_MS)
    for (const one of net) one.restart()
    await quiet()
    expect([desk.texts('laptop'), laptop.texts('desk')]).toEqual([['l2'], ['d2']])
  })
})

describe('a count that begins again', () => {
  const heard = (computer: Computer, payload: object): Promise<Record<string, unknown>> => computer.words.heard('laptop', { v: 1, t: new Date(Date.now()).toISOString(), pro: {}, told: 0, ...payload })
  const packed = (value: unknown): string => gzipSync(JSON.stringify(value)).toString('base64')

  it('lower than before is had from its start: what comes is all there, and nothing twice', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'a1', 'a2'); laptop.say('agent-b', 'b1')
    await pass(GATHER_MS)
    await pass(MINUTE)
    // Listen lost its count and its files, and the clock is of no help.
    rmSync(join(laptop.folder, 'events', 'laptop'), { recursive: true })
    laptop.countAnew('run-second', 10)
    laptop.writeNext('agent-a', 'a3'); laptop.writeNext('agent-c', 'c1')
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    // The numbers of a file rise: the one of `agent-a` is begun anew.
    expect(desk.has('laptop')).toMatchObject({ 'agent-a': [{ n: 11, text: 'a3' }], 'agent-b': [{ text: 'b1' }], 'agent-c': [{ n: 12, text: 'c1' }] })
    // One that speaks for the first time since, long after the new count began.
    desk.restart()
    laptop.writeNext('agent-a', 'a4')
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    laptop.writeNext('agent-b', 'b2')
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    desk.restart()
    await quiet()
    expect(Object.values(desk.has('laptop')).map((its) => its.map(({ text }) => text))).toEqual([['a3', 'a4'], ['b2'], ['c1']])
  })

  it('with the files still there tells no day twice', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'a1', 'a2')
    await pass(GATHER_MS)
    await pass(MINUTE)
    laptop.countAnew('run-second', 0)
    laptop.say('agent-a', 'a3')
    await pass(GATHER_MS)
    same(laptop, desk)
    expect(desk.texts('laptop')).toEqual(['a1', 'a2', 'a3'])
  })

  it('is what Listen before the update left: another computer\'s words by small numbers of its own', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    laptop.write('agent-a', ['a1', 'a2'], { at: new Date(NOW - DAY).toISOString() })
    // As they were read over the network, the day before.
    new Kept(desk.folder).append('laptop', 'agent-a', ['a1', 'a2'].map((text) => ({ at: new Date(NOW - DAY).toISOString(), from: 'agent' as const, text })))
    laptop.write('agent-a', ['a3']); laptop.write('agent-b', ['b1'])
    await desk.plug()
    expect(desk.texts('laptop')).toEqual(['a1', 'a2', 'a3', 'b1'])
    expect(desk.has('laptop')['agent-a']!.map(({ n }) => n).slice(0, 2)).toEqual([1, 2])
    desk.restart()
    laptop.say('agent-a', 'a4')
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual(['a1', 'a2', 'a3', 'b1', 'a4'])
  })

  it('killed after the file was begun anew is had all the same', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'a1')
    await pass(GATHER_MS)
    await pass(MINUTE)
    rmSync(join(laptop.folder, 'events', 'laptop'), { recursive: true })
    laptop.countAnew('run-second', 10)
    laptop.writeNext('agent-a', 'a2'); laptop.writeNext('agent-b', 'b1')
    const real = Kept.prototype.take
    let calls = 0
    const spy = vi.spyOn(Kept.prototype, 'take').mockImplementation(function (this: Kept, ...args) {
      if (++calls === 2) { desk.words.stop(); throw new Error('killed') }
      return real.apply(this, args)
    })
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    expect(calls).toBe(2)
    spy.mockRestore()
    desk.restart()
    await pass(RETRY_MS)
    same(laptop, desk)
    expect(desk.texts('laptop')).toEqual(['a2', 'b1'])
  })

  it('is not made to skip any by an empty pack, nor by a deleted agent\'s number', async () => {
    const [desk] = await pair(), run = 'run-x', message = (n: number): object => ({ n, at: new Date(NOW).toISOString(), from: 'agent', text: `text ${n}` })
    expect(await heard(desk, { words: { run, from: 0, to: 900, newest: 5 } })).toMatchObject({ chief: { words: { have: { run, n: 5 } } } })
    await heard(desk, { words: { run, from: 5, to: 6, newest: 6 }, pack: packed({ words: { 'agent-a': [message(6)] } }) })
    expect(desk.texts('laptop')).toEqual(['text 6'])
    // Had further than there ever was: from the start again.
    expect(await heard(desk, { words: { run, from: 0, to: 4, newest: 4 } })).toMatchObject({ chief: { words: { have: { run, n: 4 } } } })
    expect(await heard(desk, { purges: 7, pack: packed({ purged: [[900, 'agent-b'], [7, 'agent-c']] }) })).toMatchObject({ chief: { words: { told: 7 } } })
    // The other lost its numbers, and tells of one by a lower one.
    expect(await heard(desk, { purges: 3, pack: packed({ purged: [[3, 'agent-a']] }) })).toMatchObject({ chief: { words: { told: 3 } } })
    expect(desk.texts('laptop')).toEqual([])
  })

  it('is waited for: before Listen has one nothing is given', async () => {
    const [desk, laptop] = await pair()
    laptop.write('agent-a', ['a1'])
    rmSync(join(laptop.folder, 'own.json'))
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual([])
    laptop.say('agent-a', 'a2')
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual(['a1', 'a2'])
  })
})

describe('a deleted agent', () => {
  it('goes at a computer with no Pro too, which is given no words with it', async () => {
    const [desk, laptop] = await pair()
    await laptop.plug()
    desk.say('agent-a', 'd1'); desk.say('agent-b', 'd2')
    await pass(GATHER_MS)
    // At the laptop it is 8 days ago, at the desk it is still there.
    desk.words.proCame()
    await pass(8 * DAY, 60 * MINUTE)
    expect(laptop.texts('desk')).toEqual(['d1', 'd2'])
    desk.say('agent-b', 'not for the laptop'); desk.stand(row('agent-b'))
    sent = []
    await desk.words.forgot('desk', 'agent-a')
    await pass(GATHER_MS)
    expect(laptop.texts('desk')).toEqual(['d2'])
    for (const { from, said, answer } of sent) expect(Object.keys(body(from === 'desk' ? said : answer))).not.toEqual(expect.arrayContaining(['words']))
    expect(laptop.words.states('desk').map(({ id }) => id)).not.toContain('agent-new')
  })

  it('goes at one that is off until long after the last Pro', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'a1')
    await pass(GATHER_MS)
    desk.isOn = false
    await pass(9 * DAY, 60 * MINUTE)
    await laptop.words.forgot('laptop', 'agent-a')
    laptop.restart()
    await pass(DAY, 60 * MINUTE)
    desk.isOn = true
    laptop.words.back('desk')
    await quiet()
    expect(desk.texts('laptop')).toEqual([])
    expect(desk.turns.at(-1)).toBe(false)
  })

  it('or not, words go by their age where no Pro is any more', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'a1')
    await pass(GATHER_MS)
    await pass(20 * DAY, 60 * MINUTE)
    laptop.write('agent-a', ['a2'])
    new Kept(desk.folder).append('laptop', 'agent-b', [{ at: new Date(Date.now() + 11 * DAY).toISOString(), from: 'agent', text: 'b1' }])
    await pass(12 * DAY, 60 * MINUTE)
    expect(desk.texts('laptop')).toEqual(['b1'])
  })
})

describe('a clock', () => {
  it('that jumped ahead makes nothing old', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    for (let i = 0; i < 1_000; i++) laptop.write(`agent-${i % 5}`, [`${i} ${drawn(i, 300)}`])
    laptop.skew = 365 * DAY
    await desk.plug()
    expect(desk.texts('laptop')).toHaveLength(1_000)
    same(laptop, desk)
    expect(laptop.lines).toEqual([])
  }, 30_000)

  it('of another computer that is ahead has its words said now', async () => {
    const [desk, laptop] = await pair()
    laptop.skew = 365 * DAY
    // By that clock the Pro was there long ago, until it hears of it anew.
    desk.words.back('laptop')
    await quiet()
    laptop.say('agent-a', 'a1')
    laptop.stand(row('agent-a', { at: new Date(laptop.now()).toISOString() }))
    await pass(GATHER_MS)
    const [one] = desk.has('laptop')['agent-a']!
    expect([one!.at, desk.words.states('laptop')[0]!.at].map((at) => Math.abs(Date.parse(at) - NOW) <= GATHER_MS)).toEqual([true, true])
  })

  it('that was ahead as old words were last taken out does not keep the next from it', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'a1')
    await pass(GATHER_MS)
    const pruned = vi.spyOn(Kept.prototype, 'prune')
    desk.skew = 365 * DAY
    await pass(AGAIN_MS)
    desk.skew = 0
    pruned.mockClear()
    await pass(AGAIN_MS)
    expect(pruned).toHaveBeenCalledTimes(1)
    await pass(20 * AGAIN_MS, AGAIN_MS)
    expect(pruned).toHaveBeenCalledTimes(1)
  })
})

describe('all of a computer\'s', () => {
  it('agents are 1,000 at most, whatever comes in how many requests', async () => {
    const [desk] = await pair(), on = '0123456789abcdef'
    for (let page = 0; page < 5; page++) {
      await desk.words.heard('laptop', {
        v: 1, t: new Date(NOW).toISOString(), pro: {}, told: 0, states: { on, rev: page + 1, ...(page && { from: page }) },
        pack: gzipSync(JSON.stringify({ states: Array.from({ length: 400 }, (_, i) => row(`agent-${page}-${i}`)) })).toString('base64'),
      })
    }
    expect(desk.words.states('laptop')).toHaveLength(ROWS_MOST)
  })

  it('files are 2,000 at most: those silent longest go, and that is said once', async () => {
    const [desk] = await pair(), run = 'run-x', most = 500
    for (let page = 0; page < 5; page++) {
      const words = Object.fromEntries(Array.from({ length: most }, (_, i) => [`agent-${page * most + i}`, [{ n: page * most + i + 1, at: new Date(NOW).toISOString(), from: 'agent', text: `text ${page * most + i}` }]]))
      await desk.words.heard('laptop', { v: 1, t: new Date(NOW).toISOString(), pro: {}, told: 0, words: { run, from: page * most, to: (page + 1) * most, newest: 5 * most }, pack: gzipSync(JSON.stringify({ words })).toString('base64') })
    }
    const texts = desk.texts('laptop')
    expect([texts.length, texts[0], texts.at(-1)]).toEqual([FILES_MOST, 'text 500', 'text 2499'])
    expect(desk.lines).toEqual(['[chief] words: a computer has more than 2000 agents, and the words of those silent longest go'])
  }, 60_000)

  it('is new once the last of it has come: until then it stands as before', async () => {
    const [desk] = await pair(), on = '0123456789abcdef', more = true
    const states = async (states: object, rows: AgentRow[]): Promise<string[]> => {
      await desk.words.heard('laptop', { v: 1, t: new Date(NOW).toISOString(), pro: {}, told: 0, states: { on, ...states }, pack: gzipSync(JSON.stringify({ states: rows })).toString('base64') })
      return desk.words.states('laptop').map(({ id }) => id)
    }
    expect(await states({ rev: 1 }, [row('agent-a')])).toEqual(['agent-a'])
    desk.changes.length = 0
    expect(await states({ on: 'fedcba9876543210', rev: 1, more }, [row('agent-b')])).toEqual(['agent-a'])
    expect(await states({ on: 'fedcba9876543210', from: 1, rev: 2, more }, [row('agent-c')])).toEqual(['agent-a'])
    expect(desk.changes).toEqual([])
    expect(await states({ on: 'fedcba9876543210', from: 2, rev: 3 }, [row('agent-d')])).toEqual(['agent-b', 'agent-c', 'agent-d'])
    expect(desk.changes).toEqual(['laptop'])
  })
})

describe('a question read off a screen', () => {
  it('is given by a digest of its id, the same each time, on giving and on taking', async () => {
    const [desk, laptop] = await pair(), question = { id: 'screen:Paint the SECRET gate?\n1. Yes', text: 'Paint the gate?', options: ['Yes'] }
    laptop.stand(row('agent-a', { state: 'asking', question }))
    await quiet()
    const [first] = desk.words.states('laptop')
    expect(first!.question!.id).toMatch(/^[0-9a-f]{32}$/)
    expect(JSON.stringify(sent.map(({ said }) => body(said)))).not.toContain('SECRET')
    laptop.restart()
    laptop.stand(row('agent-a', { state: 'asking', question, name: 'Fern' }))
    await quiet()
    expect(desk.words.states('laptop')).toEqual([{ ...first, name: 'Fern' }])
    // One that sends it as it is.
    let rev = 0
    const give = async (id: string): Promise<string> => {
      await desk.words.heard('mini', { v: 1, t: new Date(NOW).toISOString(), pro: {}, told: 0, states: { on: '0123456789abcdef', rev: ++rev }, pack: gzipSync(JSON.stringify({ states: [row('agent-a', { state: 'asking', question: { ...question, id } })] })).toString('base64') })
      return desk.words.states('mini')[0]!.question!.id
    }
    expect(await give(question.id)).toBe(first!.question!.id)
    for (const id of ['toolu_01:2.b-C', 'q'.repeat(200)]) expect(await give(id)).toBe(id)
    for (const id of ['q'.repeat(201), '', 'a b', 'a/b']) expect(await give(id)).toMatch(/^[0-9a-f]{32}$/)
  })
})

describe('the files of one far behind', () => {
  it('are read from the newest, no further than what is given', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')], text = 'the garden gate is painted green and the tap still drips '.repeat(130)
    // 60 agents one after the other, each 1 MB.
    for (let agent = 0; agent < 60; agent++) laptop.write(`agent-${agent}`, Array.from({ length: 140 }, (_, i) => `${agent} ${i} ${text}`))
    const real = Kept.prototype.marks, read: string[] = []
    let atOnce = 0, longest = 0
    vi.spyOn(Kept.prototype, 'marks').mockImplementation(function* (this: Kept, machine, agent) {
      longest = Math.max(longest, ++atOnce)
      if (atOnce === 1) setImmediate(() => { atOnce = 0 })
      read.push(agent)
      yield* real.call(this, machine, agent)
    })
    // The answer is lost twice: nothing is read again for the same.
    let lost = 0
    fault = async (_, deliver) => { if (lost < 2) { lost++; await deliver(); throw new Error('notice_post timed out') } }
    await desk.plug()
    await pass(5 * RETRY_MS, RETRY_MS)
    const texts = desk.texts('laptop')
    expect(texts.at(-1)).toMatch(/^59 139 /)
    expect(texts.length * text.length).toBeGreaterThan(BEHIND_BYTES * 0.95)
    expect(read.length).toBeLessThan(20)
    expect(new Set(read).size).toBe(read.length)
    // Other work comes between two files.
    expect(longest).toBe(1)
  }, 60_000)

  it('and no longer than 7 days back: an old conversation is not read through', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')], text = 'the garden gate is painted green and the tap still drips '.repeat(130)
    laptop.write('agent-a', Array.from({ length: 1_500 }, (_, i) => `${i} ${text}`), { at: new Date(NOW - 20 * DAY).toISOString() })
    laptop.write('agent-a', Array.from({ length: 150 }, (_, i) => `now ${i} ${text}`))
    let read = 0
    const real = Kept.prototype.marks
    vi.spyOn(Kept.prototype, 'marks').mockImplementation(function* (this: Kept, machine, agent) { for (const mark of real.call(this, machine, agent)) { read++; yield mark } })
    await desk.plug()
    expect(desk.texts('laptop')).toHaveLength(150)
    expect(read).toBeLessThan(300)
  }, 30_000)
})

describe('a file that cannot be read or written', () => {
  it('is left out where it is given, said once, and the others go on', async () => {
    const [desk, laptop] = await pair()
    laptop.write('agent-a', ['a1']); laptop.write('agent-bad', ['x1'])
    held.add(laptop.file('laptop', 'agent-bad'))
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    await pass(70 * RETRY_MS, RETRY_MS)
    expect(desk.texts('laptop')).toEqual(['a1'])
    laptop.say('agent-a', 'a2')
    await pass(GATHER_MS)
    await pass(3 * AGAIN_MS, AGAIN_MS)
    expect(desk.texts('laptop')).toEqual(['a1', 'a2'])
    expect(laptop.lines.filter((line) => line.includes('left out'))).toHaveLength(1)
  })

  it('is left out where it is taken, and the others\' are had', async () => {
    const [desk, laptop] = await pair()
    held.add(desk.file('laptop', 'agent-bad'))
    laptop.write('agent-bad', ['x1']); laptop.write('agent-a', ['a1'])
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    await pass(70 * RETRY_MS, RETRY_MS)
    held.clear()
    laptop.say('agent-a', 'a2')
    await pass(GATHER_MS)
    expect(desk.texts('laptop')).toEqual(['a1', 'a2'])
    expect(desk.lines.filter((line) => line.includes('left out'))).toHaveLength(1)
  })

  it('takes nothing back of what was taken in the same request', async () => {
    const [desk] = await pair()
    desk.write('agent-d', ['d1'])
    vi.spyOn(Kept.prototype, 'marks').mockImplementation(() => { throw Object.assign(new Error('SECRET'), { code: 'EIO' }) })
    const answer = await desk.words.heard('laptop', {
      v: 1, t: new Date(NOW).toISOString(), pro: { laptop: new Date(NOW).toISOString() }, told: 0, have: { n: 0 }, words: { run: 'run-x', from: 0, to: 1, newest: 1 },
      pack: gzipSync(JSON.stringify({ words: { 'agent-a': [{ n: 1, at: new Date(NOW).toISOString(), from: 'agent', text: 'text 1' }] } })).toString('base64'),
    })
    expect(answer).toMatchObject({ chief: { words: { have: { run: 'run-x', n: 1 } } } })
    expect(desk.texts('laptop')).toEqual(['text 1'])
    expect(desk.lines).toEqual(['[chief] words: what another computer lacks could not be read (EIO)'])
  })
})

describe('a file that another program holds', () => {
  it('for some seconds is given to each of four that ask for it at once, as soon as it is free', async () => {
    const [desk, laptop] = await pair(), others = [desk, ...['mini-2', 'mini-3', 'mini-4'].map((id) => new Computer(id))]
    for (const one of others) await one.plug()
    laptop.write('agent-a', ['a1']); laptop.write('agent-b', ['b1'])
    held.add(laptop.file('laptop', 'agent-a'))
    laptop.words.wrote('words')
    await pass(GATHER_MS)
    await pass(5_000, 500)
    // Asked for by each of them, and again.
    expect(looks.filter((look) => look === `openSync ${laptop.file('laptop', 'agent-a')}`).length).toBeGreaterThan(8)
    held.clear()
    await pass(RETRY_MOST_MS, RETRY_MS)
    for (const one of others) expect(one.texts('laptop')).toEqual(['a1', 'b1'])
    same(laptop, ...others)
    expect(laptop.lines.filter((line) => line.includes('left out'))).toEqual([])
  }, 30_000)

  it('is left out after a minute of it, and not for the times it was held before', async () => {
    const [desk, laptop] = await pair(), file = laptop.file('laptop', 'agent-a')
    // Three times for a moment, an hour between them.
    for (const text of ['a1', 'a2', 'a3', 'a4']) {
      laptop.write('agent-b', [`b of ${text}`]); laptop.write('agent-a', [text])
      held.add(file)
      laptop.words.wrote('words')
      await pass(GATHER_MS + RETRY_MS)
      held.clear()
      await pass(60 * MINUTE, 10_000)
    }
    expect(Object.values(desk.has('laptop')).map((its) => its.length)).toEqual([4, 4])
    laptop.write('agent-a', ['a5']); laptop.write('agent-b', ['b5'])
    held.add(file)
    laptop.words.wrote('words')
    await pass(50_000, RETRY_MS)
    expect(desk.texts('laptop')).not.toContain('b5')
    await pass(30_000, RETRY_MS)
    expect(desk.texts('laptop')).toContain('b5')
    expect(laptop.lines.filter((line) => line.includes('left out'))).toHaveLength(1)
  }, 30_000)

  it('has its words taken out as soon as it is free, also after a restart, and holds up nothing meanwhile', async () => {
    for (const what of ['everything', 'a deleted agent', 'the words of another computer here'] as const) {
      net = []; held.clear()
      const [desk, laptop] = await pair(), file = desk.file('laptop', 'agent-a')
      laptop.say('agent-a', 'a1'); laptop.say('agent-b', 'b1')
      await pass(GATHER_MS)
      await pass(MINUTE)
      held.add(file)
      if (what === 'everything') laptop.forgotten = new Date(Date.now()).toISOString()
      else if (what === 'a deleted agent') await laptop.words.forgot('laptop', 'agent-a')
      else await desk.words.forgot('laptop', 'agent-a')
      await pass(MINUTE)
      laptop.say('agent-b', 'b2')
      await pass(GATHER_MS)
      // The other agent's words come, and it was tried less and less often, and said once.
      expect(new Kept(desk.folder).read('laptop', 'agent-b').map(({ text }) => text)).toEqual(what === 'everything' ? ['b2'] : ['b1', 'b2'])
      expect(existsSync(file)).toBe(true)
      expect(desk.lines).toEqual(['[chief] words: some that are forgotten could not be deleted yet (EBUSY)'])
      looks.length = 0
      await pass(10 * MINUTE, 5_000)
      const tries = looks.filter((look) => look.endsWith(` ${file}`) && /^(?:open|rm)/.test(look)).length
      expect([tries > 5, tries < 20]).toEqual([true, true])
      desk.restart()
      await pass(10 * RETRY_MS, RETRY_MS)
      expect(existsSync(file)).toBe(true)
      held.clear()
      await pass(RETRY_MOST_MS, RETRY_MS)
      expect(existsSync(file)).toBe(false)
      expect(desk.texts('laptop')).toEqual(what === 'everything' ? ['b2'] : ['b1', 'b2'])
      // It is over: nothing is tried any more, and nothing comes back.
      looks.length = 0
      await pass(10 * MINUTE, 5_000)
      expect(looks).toEqual([])
      desk.restart(); laptop.restart()
      await quiet()
      expect(desk.texts('laptop')).toEqual(what === 'everything' ? ['b2'] : ['b1', 'b2'])
      for (const one of net) { one.words.stop(); rmSync(one.folder, { recursive: true, force: true }) }
    }
  }, 60_000)

  it('is freed after the last Pro has long gone, and its words go all the same, but none that came since', async () => {
    const [desk, laptop] = await pair(), file = desk.file('laptop', 'agent-a')
    laptop.say('agent-a', 'a1')
    await pass(GATHER_MS)
    await pass(MINUTE)
    held.add(file)
    await desk.words.forgot('laptop', 'agent-a')
    held.clear()
    // Free, and a word comes before it is tried again.
    await pass(RETRY_MS / 2)
    laptop.write('agent-a', ['a2'])
    laptop.words.wrote('states')
    await quiet()
    await pass(MINUTE)
    expect(desk.texts('laptop')).toEqual(['a2'])
    held.add(file)
    await desk.words.forgot('laptop', 'agent-a')
    await pass(9 * DAY, 60 * MINUTE)
    expect(desk.turns.at(-1)).toBe(false)
    held.clear()
    await pass(MINUTE)
    expect(desk.texts('laptop')).toEqual([])
  }, 30_000)
})

describe('another account', () => {
  it('signed in during a request has nothing of the one before', async () => {
    for (const isAnswer of [true, false]) {
      net = []
      const [desk, laptop] = await pair(), first = desk.folder, second = join(root, `second-${String(isAnswer)}`)
      laptop.write('agent-a', ['a1'])
      const change = (): void => { desk.folder = second; mkdirSync(second, { recursive: true }) }
      if (isAnswer) {
        // It asks, and by the time it is answered another is signed in.
        fault = async (_, deliver) => { fault = null; await deliver(); change() }
        desk.words.back('laptop')
      } else {
        // It is given them, and another is signed in as they are written.
        const real = Kept.prototype.keep
        vi.spyOn(Kept.prototype, 'keep').mockImplementation(async function (this: Kept, ...args) {
          await real.apply(this, args)
          if (this.folder === join(first, 'events')) change()
        })
        laptop.words.wrote('words')
      }
      await pass(GATHER_MS)
      vi.restoreAllMocks()
      expect(desk.folder).toBe(second)
      const words = JSON.parse(existsSync(join(second, 'words.json')) ? readFileSync(join(second, 'words.json'), 'utf8') : '{"had":{}}') as { had: object }
      expect([desk.texts('laptop'), words.had]).toEqual([[], {}])
      for (const one of net) one.words.stop()
      rmSync(laptop.folder, { recursive: true, force: true }); rmSync(first, { recursive: true, force: true })
    }
  })
})
