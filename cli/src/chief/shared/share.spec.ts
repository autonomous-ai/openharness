// The person's computers, each with its own folder, Chief or none, on a network that a test can cut: what one Chief
// remembers is what each remembers, one of them thinks, and a decision is answered once.
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefLine } from '../types.js'
import { openNotes } from '../brain/notes.js'
import { stamp } from '../brain/page.js'
import { Book, none, TALK_DAYS } from './book.js'
import { chosenOf, OWN_FILE, readOwn } from './ownModel.js'
import { AGAIN_MS, FIRST_MS, GONE_MS, HERE_MS, OVER_MS, PAGE_BYTES, RETRY_MOST_MS, Share, SOON_MS, TAKE_MS, TAKEN_MS } from './share.js'

const root = mkdtempSync(join(tmpdir(), 'chief-share-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let made = 0
let net: Computer[] = []
/** Every request that was made, as what crossed: from, to, bytes. */
let sent: Array<{ from: string; to: string; bytes: number; text: string }>
/** Pairs that cannot reach each other. */
let cut: Set<string>
let inFlight = 0

class Computer {
  readonly folder = join(root, `c${++made}`)
  readonly told: ChiefLine[] = []
  readonly volumes: string[] = []
  /** Whether Chief was to be quiet, each time it was told that changed. */
  readonly quiets: boolean[] = []
  readonly lines: string[] = []
  isOn = true
  isOld = false
  /** Its Chief is older than the own model's field: it neither says one nor reads one. */
  isOlder = false
  /** Taken out of the account: no other computer lists it any more. */
  isOut = false
  isStarting = false
  isKnown = true
  /** How far its clock is off. */
  skew = 0
  /** Chief's own process: its Book, while it runs. */
  chief: Book | null = null
  starts = 0
  /** Until when each forgetting here was. */
  readonly untils: string[] = []
  /** How often a talk here was taken over elsewhere. */
  overs = 0
  share = this.start()
  constructor(readonly id: string) { net.push(this) }

  start(): Share {
    return new Share({
      folder: () => this.folder, computers: () => (this.isKnown ? net.filter((other) => other !== this && !other.isOut).map(({ id, isOn }) => ({ id, isOn })) : null),
      forgot: (until) => { this.untils.push(until) },
      without: async (body) => {
        const ran = this.chief !== null
        this.chief = null
        if (ran) this.share.chiefWent()
        try { return await body() } finally { if (ran) this.run() }
      },
      ask: (to, payload, timeoutMs) => ask(this, net.find(({ id }) => id === to)!, payload, timeoutMs),
      tell: (line) => { this.told.push(line) }, log: (line) => { this.lines.push(line) }, volume: (pro, level) => { this.volumes.push(`${pro} ${level}`) }, over: () => { this.overs++ }, quiet: () => { this.quiets.push(this.share.isQuiet) }, now: () => Date.now() + this.skew,
    })
  }
  /** A Pro is plugged in, and Chief comes up. */
  async plug(): Promise<this> {
    this.share.proCame()
    await quiet()
    this.run()
    await quiet()
    return this
  }
  run(): void { this.starts++; this.chief = new Book(this.folder, () => Date.now() + this.skew); this.share.chiefCame() }
  /** Everything in its folder, as text. */
  get all(): string { return existsSync(this.folder) ? readdirSync(this.folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n') : '' }
  write(heard: string): void { this.chief!.write('talk', { t: new Date(Date.now()).toISOString(), heard, said: '' }); this.share.wrote() }
  decide(id: string, more: object = {}): void { this.chief!.write('decisions', { id, t: '', agent: 'a', question: '', spoken: '', why: '', facts: [], options: [], ...more }); this.share.wrote() }
  get talk(): string[] { return this.file('talk').split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { heard: string }).heard).sort() }
  file(kind: string): string { const path = join(this.folder, `${kind}.jsonl`); return existsSync(path) ? readFileSync(path, 'utf8') : '' }
  /** They touch its Pro; with [talk] they begin one by it, or take it over. */
  async touch(talk = false): Promise<void> { this.share.acted(); if (talk) this.share.talks(true); await quiet() }
  /** The devices process started again, its Pro still there. */
  async restart(): Promise<void> { this.share.stop(); this.share = this.start(); await this.plug() }
  /** Whether a talk is on at another computer, as its Chief was last told. */
  get talks(): boolean | undefined { return this.told.findLast((line): line is { talks: boolean } => 'talks' in line)?.talks }
  /** Whether a Pro is plugged in at any of the computers, as its Chief was last told. */
  get plugged(): boolean | undefined { return this.told.findLast((line): line is { plugged: boolean } => 'plugged' in line)?.plugged }
  get thinks(): boolean | undefined { return this.told.findLast((line): line is { thinks: boolean } => 'thinks' in line)?.thinks }
}

/** One sealed request: what crosses is text, and it takes real time, or never comes back. */
async function ask(from: Computer, to: Computer, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
  const older = (said: unknown): unknown => { if (said && typeof said === 'object') delete (said as { own?: unknown }).own; return said }
  if (from.isOlder) older(payload)
  const text = JSON.stringify(payload)
  sent.push({ from: from.id, to: to.id, bytes: text.length, text })
  if (!to.isOn || !from.isOn || cut.has(from.id + to.id) || cut.has(to.id + from.id)) {
    await new Promise((done) => setTimeout(done, timeoutMs))
    throw new Error('notice_post timed out')
  }
  // The relay seals to the account's computers alone.
  if (from.isOut || to.isOut) throw new Error('NOT_ALLOWED')
  if (to.isOld) throw new Error('BAD_REQUEST')
  if (to.isStarting) throw new Error('NOT_ALLOWED')
  inFlight++
  try {
    await new Promise((next) => setImmediate(next))
    const given = (JSON.parse(text) as { chief: unknown }).chief, answer = JSON.parse(JSON.stringify(await to.share.heard(from.id, to.isOlder ? older(given) : given))) as Record<string, unknown>
    return to.isOlder || from.isOlder ? { ...answer, ...(answer.chief !== undefined && { chief: older(answer.chief) }) } : answer
  } finally { inFlight-- }
}
/** Until nothing is on its way: packing and reading take real time, the clock none. */
async function quiet(): Promise<void> {
  for (let still = 0; still < 25; still++) {
    await new Promise((next) => setImmediate(next))
    await new Promise((next) => process.nextTick(next))
    if (inFlight) still = 0
    await Promise.all(net.map(({ share }) => (share as unknown as { working: Promise<unknown> }).working))
  }
}
const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); await quiet() }

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-29T03:00:00.000Z'), toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  net = []; sent = []; cut = new Set()
})
afterEach(() => { for (const { share } of net) share.stop(); vi.useRealTimers() })

describe('what is written on one computer', () => {
  it('is on every other that is on within half a second, with Chief there or not, in one request each', async () => {
    const [desk, laptop, mini] = [new Computer('desk'), new Computer('laptop'), new Computer('mini')]
    await desk.plug()
    sent = []
    desk.write('open it tonight')
    await pass(SOON_MS + 100)
    for (const one of [laptop, mini]) expect(one.talk).toEqual(['open it tonight'])
    expect(sent.map(({ to }) => to).sort()).toEqual(['laptop', 'mini'])
    expect(sent.every(({ bytes }) => bytes < 1_000)).toBe(true)
    // Neither has a Chief to tell.
    expect(laptop.told).toEqual([{ shared: true }])
  })

  it('is known where the Pro is plugged in next before Chief is up there, also when the first computer is off by then', async () => {
    const [desk, mini] = [new Computer('desk'), new Computer('mini')]
    await desk.plug()
    desk.write('one'); desk.decide('d1-aaa', { how: 'said' })
    await pass(SOON_MS)
    desk.isOn = false
    const laptop = new Computer('laptop')
    laptop.share.proCame()
    await quiet()
    expect(laptop.talk).toEqual(['one'])
    expect(laptop.file('decisions')).toBe(mini.file('decisions'))
    // Exactly as it was written.
    expect(laptop.file('decisions')).toBe(desk.file('decisions'))
  })

  it('reaches a computer that was off when it is back, whoever wrote it', async () => {
    const [desk, laptop, mini] = [new Computer('desk'), new Computer('laptop'), new Computer('mini')]
    await desk.plug()
    mini.isOn = false
    desk.write('while it was off')
    await pass(SOON_MS)
    desk.isOn = false
    await laptop.plug()
    laptop.write('and from here')
    await pass(SOON_MS)
    expect(mini.talk).toEqual([])
    mini.isOn = true
    laptop.share.back('mini')
    await quiet()
    expect(mini.talk).toEqual(['and from here', 'while it was off'])
    desk.isOn = true
    laptop.share.back('desk')
    await quiet()
    expect(desk.talk).toEqual(['and from here', 'while it was off'])
  })

  it('joins when two wrote apart', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug(); await laptop.plug()
    cut.add('desklaptop')
    desk.write('d1'); laptop.write('l1'); desk.write('d2'); laptop.write('l2')
    await pass(20_000)
    expect([desk.talk, laptop.talk]).toEqual([['d1', 'd2'], ['l1', 'l2']])
    cut.clear()
    await pass(AGAIN_MS)
    for (const one of [desk, laptop]) expect(one.talk).toEqual(['d1', 'd2', 'l1', 'l2'])
    expect(desk.told.filter((line) => 'shared' in line)).not.toHaveLength(0)
  })

  it('goes in pages when it is long, both ways at once', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    cut.add('desklaptop')
    await desk.plug(); await laptop.plug()
    // As a year of it lies there.
    const words = (n: number) => Array.from({ length: 60 }, (_, i) => (n * 7919 + i * 104_729).toString(36)).join(' ')
    const year = (of: Computer, name: string, count: number) => appendFileSync(join(of.folder, 'talk.jsonl'), Array.from({ length: count }, (_, i) => `{"on":"${of.chief!.me}","n":${i + 1},"w":"2026-12-29T03:00:00.000Z","t":"","heard":"${name}${i} ${words(i)}","said":""}\n`).join(''))
    year(desk, 'd', 4_000); year(laptop, 'l', 2_000)
    cut.clear()
    sent = []
    // The request from before was lost with the way there, and is not waited for.
    desk.share.back('laptop')
    for (let i = 0; i < 40 && laptop.talk.length < 6_000; i++) await quiet()
    expect(laptop.talk).toHaveLength(6_000)
    expect(desk.talk).toEqual(laptop.talk)
    const bytes = desk.file('talk').length
    expect(sent.length).toBeGreaterThan(2)
    // These words are drawn, and pack to a half: a quarter of a page goes at a time.
    expect(sent.length).toBeLessThan(4 * bytes / PAGE_BYTES + 5)
    // Sealed it is a third more, and the relay takes 256 KB from a computer.
    expect(Math.max(...sent.map((one) => one.bytes)) * 4 / 3).toBeLessThan(250 * 1024)
  }, 60_000)

  it('is asked of no computer but the account\'s others: the lane tells of each that is there, this one too', async () => {
    const [desk] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    sent = []
    desk.share.back('desk'); desk.share.back('a stranger')
    await quiet()
    expect(sent).toEqual([])
  })

  it('is asked for again soon where no answer came, less and less often, and never of one that is off', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    // It is on, and does not answer yet: its devices are starting.
    laptop.isStarting = true
    await desk.plug()
    desk.write('one')
    await pass(3_500)
    const asked = sent.length
    expect(asked).toBeGreaterThanOrEqual(3)
    expect(desk.lines).toEqual(['[chief] share: a computer did not answer (NOT_ALLOWED)'])
    await pass(60 * 60_000)
    expect((sent.length - asked) / 60).toBeLessThan(1.5)
    laptop.isStarting = false
    await pass(RETRY_MOST_MS)
    expect(laptop.talk).toEqual(['one'])
    laptop.isOn = false
    sent = []
    await pass(60 * 60_000)
    expect(sent.filter(({ from }) => from === 'desk')).toEqual([])
  })

  it('is kept a month where it was said, on a computer that only has a copy too', async () => {
    const [desk, mini] = [new Computer('desk'), new Computer('mini')]
    await desk.plug()
    desk.write('old'); desk.write('older than its last')
    await pass(1_000)
    expect(mini.talk).toHaveLength(2)
    vi.setSystemTime(Date.now() + 40 * 24 * 60 * 60_000)
    desk.write('new')
    await pass(1_000)
    // Each day it is looked at once, as something comes.
    expect(mini.talk).toEqual(['new'])
  })

  it('is on this disk before another computer is given it: a power cut would have its number used for the next line, which nobody took', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    let keep = (): void => {}
    const kept = vi.spyOn(Book.prototype, 'kept').mockImplementationOnce(() => new Promise<void>((done) => { keep = done }))
    desk.write('one')
    await vi.advanceTimersByTimeAsync(SOON_MS)
    await vi.waitFor(() => expect(kept).toHaveBeenCalled())
    for (let i = 0; i < 20; i++) await new Promise((next) => setImmediate(next))
    expect(laptop.talk).toEqual([])
    keep()
    await quiet()
    expect(laptop.talk).toEqual(['one'])
    kept.mockRestore()
  })

  it('is said in no log line', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    desk.write('SECRET')
    await pass(SOON_MS)
    expect(laptop.lines).toEqual(['[chief] share: 1 lines from another computer'])
    expect([...desk.lines, ...laptop.lines].join()).not.toMatch(/SECRET|desk|laptop/)
  })
})

// "Your own model" (part 9): set once for every computer of theirs, its key in no line of the book and no log.
describe('their own model', () => {
  const KEY = 'sk-made-up-0123456789abcdef', NEW_KEY = 'sk-made-up-fedcba9876543210'
  const talk = (url: string, key?: string) => ({ url, model: 'their-talk', ...(key && { key }) })
  const chosen = (computer: Computer) => readOwn(computer.folder).talk
  const keyOf = (computer: Computer) => chosenOf(readOwn(computer.folder), 'talk')?.key

  it('is on every other computer at once, on one that was off when it is back, and Chief starts again on it there', async () => {
    const [desk, laptop, mini] = [new Computer('desk'), new Computer('laptop'), new Computer('mini')]
    await desk.plug(); await laptop.plug()
    mini.isOn = false
    const starts = laptop.starts
    await desk.share.own('talk', talk('https://models.example', KEY))
    await quiet()
    // [by] is the desk's own letters in its book.
    expect(chosen(desk)).toEqual({ n: 1, by: expect.any(String), ...talk('https://models.example', KEY) })
    expect(chosen(laptop)).toEqual(chosen(desk))
    expect(laptop.starts).toBe(starts + 1)
    expect(chosen(mini)).toBeUndefined()
    mini.isOn = true
    desk.share.back('mini')
    await quiet()
    expect(keyOf(mini)).toBe(KEY)
  })

  it('changed or taken back on one is so on every one, and a computer taken out of the account gets no more of it', async () => {
    const [desk, laptop, old] = [new Computer('desk'), new Computer('laptop'), new Computer('old')]
    await desk.plug(); await laptop.plug(); await old.plug()
    await desk.share.own('talk', talk('https://models.example', KEY))
    await quiet()
    old.isOut = true
    await laptop.share.own('talk', talk('https://models.example', NEW_KEY))
    await quiet()
    expect([keyOf(desk), keyOf(laptop), keyOf(old)]).toEqual([NEW_KEY, NEW_KEY, KEY])
    await desk.share.own('talk', null)
    await quiet()
    expect(chosen(desk)).toEqual({ n: 3, by: expect.any(String), gone: true })
    expect(chosen(laptop)).toEqual(chosen(desk))
    expect(keyOf(old)).toBe(KEY)
    expect(sent.filter(({ to, from, text }) => (to === 'old' || from === 'old') && text.includes(NEW_KEY))).toEqual([])
  })

  it('is left as it is by an exchange with a Chief older than it: neither taken for gone nor written back empty', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    laptop.isOlder = true
    await desk.plug(); await laptop.plug()
    await desk.share.own('think', { url: 'https://models.example', model: 'their-think', key: KEY })
    await quiet()
    laptop.write('from the older one')
    await pass(SOON_MS)
    expect(desk.talk).toEqual(['from the older one'])
    expect(readOwn(desk.folder).think?.n).toBe(1)
    expect(existsSync(join(laptop.folder, OWN_FILE))).toBe(false)
  })

  it('has its key in no line of the book, no log line and nothing but its own file', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug(); await laptop.plug()
    await desk.share.own('ideas', { url: 'https://models.example', model: 'their-ideas', key: KEY })
    desk.write('a line after it')
    await pass(SOON_MS)
    for (const computer of [desk, laptop]) {
      const files = readdirSync(computer.folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name !== OWN_FILE)
      expect(files.map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n')).not.toContain(KEY)
      expect([...computer.lines, ...computer.told.map((line) => JSON.stringify(line))].join('\n')).not.toContain(KEY)
    }
    expect(laptop.talk).toEqual(['a line after it'])
  })
})

describe('the page', () => {
  const page = (projects: Record<string, string>): string => Object.entries(projects).map(([name, line]) => `## ${name}\n- ${line} (${stamp(Date.now())})\n`).join('\n')
  const writes = (one: Computer, projects: Record<string, string>): void => { one.chief!.writePage(page(projects), { read: { [one.id]: 7 } }); one.share.wrote() }
  it('goes to a Chief that rests', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    await pass(1_000)
    await laptop.plug()
    writes(laptop, { Shop: 'Live' })
    await pass(SOON_MS)
    expect(desk.chief!.page()).toEqual(laptop.chief!.page())
  })
  it('of two that thought apart has the projects of both on both, and is given no more after that', async () => {
    const [desk, laptop] = [await new Computer('desk').plug(), await new Computer('laptop').plug()]
    await pass(SOON_MS)
    cut.add('desklaptop')
    writes(desk, { Shop: 'Live' })
    await pass(1_000)
    writes(laptop, { Docs: 'Done' })
    await pass(GONE_MS)
    cut.clear()
    laptop.share.back('desk'); desk.share.back('laptop')
    await pass(AGAIN_MS + 5_000)
    for (const one of [desk, laptop]) expect(one.chief!.page()).toMatchObject({ text: expect.stringMatching(/## Docs\n- Done[^]*## Shop\n- Live/), read: { desk: 7, laptop: 7 } })
    expect(desk.chief!.page()).toEqual(laptop.chief!.page())
    const crossed = sent.length
    await pass(60_000)
    for (const { text } of sent.slice(crossed)) expect(text).not.toContain('Done')
  })
})

describe('how loud a Pro speaks', () => {
  const pro = 'ab'.repeat(8)
  it('expires the log on a peer seven days after the last look, and keeps marks', async () => {
    const desk = await new Computer('desk').plug(), laptop = await new Computer('laptop').plug()
    const steps = join(laptop.folder, 'steps')
    new Book(desk.folder).write('settings', { steps: true })
    desk.share.wrote()
    await pass(2 * SOON_MS)
    expect(existsSync(steps)).toBe(true)
    writeFileSync(join(steps, '2026-12-29.jsonl'), 'private')
    writeFileSync(join(laptop.folder, 'marks.jsonl'), 'kept')
    vi.setSystemTime(Date.now() + 7 * 86_400_000)
    await laptop.restart()
    await pass(2 * SOON_MS)
    expect(existsSync(steps)).toBe(false)
    expect(readFileSync(join(laptop.folder, 'marks.jsonl'), 'utf8')).toBe('kept')
  })

  it('keeps the log of the steps at each of their computers or at none, by their newest word; one that was off deletes its own once it is back', async () => {
    const desk = await new Computer('desk').plug(), laptop = await new Computer('laptop').plug(), away = await new Computer('away').plug()
    const has = (): boolean[] => [desk, laptop, away].map(({ folder }) => existsSync(join(folder, 'steps')))
    // As `harness chief watch` says it, from a process of its own.
    const says = async (at: Computer, steps: boolean): Promise<void> => { new Book(at.folder, () => Date.now() + at.skew).write('settings', { steps }); at.share.wrote(); await pass(2 * SOON_MS) }
    mkdirSync(join(away.folder, 'steps'))
    await pass(60_000)
    // One from before there was such a line goes on.
    expect(has()).toEqual([false, false, true])
    await says(laptop, true)
    expect(has()).toEqual([true, true, true])
    writeFileSync(join(away.folder, 'steps', '2026-12-29.jsonl'), 'their words')
    away.isOn = false
    await says(desk, false)
    expect(has()).toEqual([false, false, true])
    away.isOn = true
    desk.share.back('away')
    await pass(5_000)
    expect(has()).toEqual([false, false, false])
    // On again, the lines of before are read anew as Harness starts, and what is kept since stays.
    await says(laptop, true)
    writeFileSync(join(laptop.folder, 'steps', '2026-12-29.jsonl'), 'a step')
    await laptop.restart()
    expect([has(), readFileSync(join(laptop.folder, 'steps', '2026-12-29.jsonl'), 'utf8')]).toEqual([[true, true, true], 'a step'])
    // A line that is neither is no setting.
    new Book(desk.folder).write('settings', { steps: 'yes' })
    desk.share.wrote()
    await pass(2 * SOON_MS)
    expect(laptop.file('settings')).not.toContain('yes')
  })

  it('is what the person asked for last, at any computer, with Chief there or not, and after a restart', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    await desk.share.setVolume(pro, 6)
    await pass(SOON_MS)
    expect([desk.volumes, laptop.volumes]).toEqual([[`${pro} 6`], [`${pro} 6`]])
    // Its clock is behind: what was asked for later is later all the same.
    laptop.skew = -60_000
    await laptop.share.setVolume(pro, 3)
    laptop.share.back('desk')
    await quiet(); await pass(SOON_MS)
    expect(desk.volumes.at(-1)).toBe(`${pro} 3`)
    desk.share.stop()
    desk.volumes.length = 0
    desk.share = desk.start()
    await desk.plug()
    expect(desk.volumes.at(-1)).toBe(`${pro} 3`)
  })
})

describe('quiet', () => {
  const MINUTE = 60_000
  const at = (ms: number): string => new Date(Date.now() + ms).toISOString()
  const lines = (computer: Computer): number => computer.file('quiet').split('\n').filter(Boolean).length

  it('is the longest that was said at any computer, by its count and never by a clock, sent at once, and outlives a restart', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug(); await laptop.plug()
    await desk.share.told(at(10 * MINUTE))
    // No wait for more to come with it: it cuts what the others say.
    await quiet()
    expect([desk.share.isQuiet, laptop.share.isQuiet, laptop.quiets.at(-1)]).toEqual([true, true, true])
    // Its clock is ten minutes behind: what was said later is later all the same.
    laptop.skew = -10 * MINUTE
    await laptop.share.told(at(60 * MINUTE))
    await quiet()
    desk.share.stop()
    desk.share = desk.start()
    await desk.plug()
    await pass(30 * MINUTE)
    expect([desk.share.isQuiet, laptop.share.isQuiet]).toEqual([true, true])
    laptop.skew = 0
    await pass(31 * MINUTE)
    expect([desk.share.isQuiet, laptop.share.isQuiet]).toEqual([false, false])
  })

  it('said for less than what was said before shortens nothing', async () => {
    const desk = await new Computer('desk').plug()
    await desk.share.told(at(60 * MINUTE))
    await desk.share.told(at(10 * MINUTE))
    expect(lines(desk)).toBe(1)
    await pass(59 * MINUTE)
    expect(desk.share.isQuiet).toBe(true)
  })

  it('is over at every computer with a time that has passed, whatever was said before; with none on, that writes nothing', async () => {
    const [desk, laptop] = [await new Computer('desk').plug(), await new Computer('laptop').plug()]
    await desk.share.told(at(60 * MINUTE))
    await quiet()
    expect(laptop.share.isQuiet).toBe(true)
    await laptop.share.told(at(0))
    await quiet()
    expect([desk.share.isQuiet, desk.quiets.at(-1), laptop.share.isQuiet, laptop.quiets.at(-1)]).toEqual([false, false, false, false])
    await desk.share.told(at(0))
    expect(lines(desk)).toBe(2)
    // And they may want it again.
    await desk.share.told(at(10 * MINUTE))
    await quiet()
    expect(laptop.share.isQuiet).toBe(true)
  })

  // Until 2026-12-31 a hold of the light wrote one with no end, which only the next hold took back: Chief would be quiet for good.
  it('that a hold of the light left is none any more, here or from a computer with an older Harness', async () => {
    const [desk, laptop] = [await new Computer('desk').plug(), await new Computer('laptop').plug()]
    desk.chief!.write('quiet', { q: 1, is: true, by: 'hold' })
    laptop.chief!.write('quiet', { q: 7, is: true, by: 'hold' })
    laptop.share.wrote()
    await quiet()
    await desk.restart()
    expect([lines(desk), desk.share.isQuiet]).toEqual([2, false])
    await desk.share.told(at(10 * MINUTE))
    expect(desk.share.isQuiet).toBe(true)
    await pass(11 * MINUTE)
    expect(desk.share.isQuiet).toBe(false)
  })

  it('said at one holds at a computer that comes later too, before it begins anything', async () => {
    const desk = await new Computer('desk').plug()
    await desk.share.told(at(60 * MINUTE))
    await quiet()
    const laptop = await new Computer('laptop').plug()
    await quiet()
    expect(laptop.share.isQuiet).toBe(true)
    await pass(59 * MINUTE)
    expect([desk.share.isQuiet, laptop.share.isQuiet]).toEqual([true, true])
  })

  it('said for a time ends by itself then, at every computer, and each is told', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug(); await laptop.plug()
    await desk.share.told(at(10 * MINUTE))
    await quiet()
    expect([desk.quiets, laptop.quiets]).toEqual([[true], [true]])
    await pass(10 * MINUTE)
    expect([desk.quiets, laptop.quiets, desk.share.isQuiet]).toEqual([[true, false], [true, false], false])
  })
})

describe('the one that thinks', () => {
  it('is the only one there is, at once', async () => {
    const desk = new Computer('desk')
    desk.share.proCame(); desk.run()
    await quiet()
    // What came into its files while it opened them is told of first.
    expect(desk.told).toEqual([{ shared: true }, { talks: false }, { plugged: true }, { thinks: true }])
  })

  it('is the one whose Pro came last, from where the one before had thought to, and back again', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    expect(desk.thinks).toBe(true)
    desk.share.wrote('2026-12-29T02:59:00.000Z')
    await pass(60_000)
    await laptop.plug()
    expect(laptop.told.filter((line) => 'thinks' in line)).toEqual([{ thinks: true, from: '2026-12-29T02:59:00.000Z' }])
    expect(desk.thinks).toBe(false)
    laptop.share.wrote('2026-12-29T03:01:00.000Z')
    await pass(60_000)
    desk.share.proCame()
    await quiet()
    expect(desk.told.findLast((line) => 'thinks' in line)).toEqual({ thinks: true, from: '2026-12-29T03:01:00.000Z' })
    expect(laptop.thinks).toBe(false)
  })

  it('is over soon when it is out of reach, and after 90 s without a word; it is never two that can hear each other', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    await pass(1_000)
    await laptop.plug()
    for (let s = 0; s < 600; s += 30) { await pass(HERE_MS); expect([desk.thinks, laptop.thinks]).toEqual([false, true]) }
    laptop.isOn = false
    await pass(OVER_MS - HERE_MS)
    expect(desk.thinks).toBe(false)
    await pass(HERE_MS * 2)
    expect(desk.thinks).toBe(true)
    laptop.isOn = true
    desk.share.back('laptop')
    await quiet()
    expect([desk.thinks, laptop.thinks]).toEqual([false, true])
    // A network that is gone for a moment changes nothing.
    const told = desk.told.length
    desk.share.gone('laptop')
    await pass(GONE_MS - 1_000)
    desk.share.back('laptop')
    await pass(2_000)
    expect([desk.thinks, desk.told.length]).toEqual([false, told])
    laptop.isOn = false
    desk.share.gone('laptop')
    await pass(GONE_MS)
    expect(desk.thinks).toBe(true)
  })

  it('is the next one as soon as its Chief ends, and none waits for a word of it', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    await pass(1_000)
    await laptop.plug()
    laptop.share.chiefWent()
    await quiet()
    expect(desk.thinks).toBe(true)
  })

  it('is one of two whose Pros came in the same moment', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    desk.share.proCame(); laptop.share.proCame()
    desk.run(); laptop.run()
    await quiet(); await pass(HERE_MS)
    expect([desk.thinks, laptop.thinks].sort()).toEqual([false, true])
  })

  it('waits for the others\' lines first: for the list of them, and no longer than ten seconds', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    desk.write('decided')
    await pass(1_000)
    laptop.isKnown = false
    await laptop.plug()
    expect(laptop.thinks).toBeUndefined()
    laptop.isKnown = true
    laptop.share.listed()
    await quiet()
    expect([laptop.thinks, laptop.talk]).toEqual([true, ['decided']])
    const mini = new Computer('mini')
    for (const other of [desk, laptop]) cut.add(`mini${other.id}`)
    mini.share.proCame(); mini.run()
    await pass(FIRST_MS - 100)
    expect(mini.thinks).toBeUndefined()
    await pass(200)
    expect(mini.thinks).toBe(true)
    // One that answers a moment later is waited for.
    const air = new Computer('air')
    desk.isStarting = true
    air.share.proCame(); air.run()
    await pass(500)
    expect(air.thinks).toBeUndefined()
    desk.isStarting = false
    await pass(1_000)
    expect([air.thinks, air.talk]).toEqual([true, ['decided']])
  })

  it('that slept for hours hears the others before it thinks, when its Pro is plugged in again', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await laptop.plug()
    await pass(1_000)
    await desk.plug()
    // Asleep, nothing of it runs and nothing reaches it, and the desk goes on.
    cut.add('desklaptop')
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000)
    desk.write('decided meanwhile'); desk.share.wrote('2026-12-29T04:59:00.000Z')
    laptop.told.length = 0
    const thought = () => laptop.told.filter((line) => 'thinks' in line)
    // Awake, before its network is: it does not think that it is alone.
    await pass(HERE_MS)
    expect(thought()).toEqual([])
    laptop.share.proCame()
    await pass(500)
    expect(thought()).toEqual([])
    cut.clear()
    laptop.share.back('desk')
    await quiet()
    expect(laptop.talk).toEqual(['decided meanwhile'])
    expect(thought()).toEqual([{ thinks: true, from: '2026-12-29T04:59:00.000Z' }])
    // One that was the one that thinks stops until it has heard them, and with nobody to hear nothing changes.
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000)
    laptop.told.length = 0
    await pass(HERE_MS)
    expect(thought()).toEqual([{ thinks: false }, { thinks: true, from: '2026-12-29T04:59:00.000Z' }])
    for (const { share } of net.splice(0)) share.stop()
    const alone = new Computer('alone')
    await alone.plug()
    alone.told.length = 0
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000)
    await pass(HERE_MS)
    expect(alone.told).toEqual([])
  })

  it('is never decided by a throw: a folder that cannot be read costs Chief its sharing, and the devices nothing', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')], unheard: unknown[] = []
    const hear = (error: unknown) => { unheard.push(error) }
    process.on('unhandledRejection', hear)
    try {
      await desk.plug()
      desk.share.stop()
      desk.share = desk.start()
      writeFileSync(join(desk.folder, 'book.json'), '{"me":')
      mkdirSync(join(desk.folder, 'book.json.d'), { recursive: true })
      rmSync(join(desk.folder, 'book.json'))
      mkdirSync(join(desk.folder, 'book.json'))
      desk.told.length = 0
      desk.share.proCame(); desk.share.chiefCame()
      await pass(FIRST_MS + HERE_MS * 3)
      // It thinks all the same: nothing else would.
      expect(desk.told.filter((line) => 'thinks' in line)).toEqual([{ thinks: true }])
      expect(await laptop.share.heard('desk', { me: 'aaaaaaaa' })).toHaveProperty('chief')
      expect(unheard).toEqual([])
    } finally { process.off('unhandledRejection', hear) }
  })

  it('remembers how far another had thought after its own start, with that computer off', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    desk.share.wrote('2026-12-29T02:59:00.000Z')
    await pass(1_000)
    desk.isOn = false
    laptop.share.stop()
    laptop.share = laptop.start()
    await laptop.plug()
    expect(laptop.told.findLast((line) => 'thinks' in line)).toEqual({ thinks: true, from: '2026-12-29T02:59:00.000Z' })
  })
})

describe('where they are', () => {
  let desk: Computer, laptop: Computer
  /** Where Chief may begin a talk. */
  const where = (): string[] => net.filter(({ share }) => share.mayBegin).map(({ id }) => id)
  /** The two of them, with the desk's clock so far off. */
  const two = async (skew = 0): Promise<void> => {
    for (const { share } of net.splice(0)) share.stop();
    [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    desk.skew = skew
    await desk.plug()
    await pass(1_000)
    await laptop.plug()
  }
  beforeEach(() => two())

  it('is where a Pro came last until they do anything, and then where they did it last, however far apart the clocks are', async () => {
    expect(where()).toEqual(['laptop'])
    await two(-3 * 60 * 60_000)
    for (const one of [desk, laptop, desk]) {
      await one.touch()
      expect(where()).toEqual([one.id])
    }
  })

  it('is one of two that they touched in the same moment', async () => {
    desk.share.acted(); laptop.share.acted()
    await quiet()
    expect(where()).toHaveLength(1)
  })

  it('is told at once where Chief is at work and nowhere else, and while they stay once in 30 s, for that Chief to know they are there', async () => {
    const mini = new Computer('mini')
    sent = []; laptop.told.length = 0
    await desk.touch()
    expect(sent.map(({ to }) => to)).toEqual(['laptop'])
    expect(sent[0]!.bytes).toBeLessThan(150)
    expect(laptop.told).toEqual([{ seen: true }])
    for (let i = 0; i < 20; i++) await desk.touch()
    expect(sent).toHaveLength(1)
    await pass(HERE_MS)
    sent = []; laptop.told.length = 0
    await desk.touch(); await desk.touch()
    expect(sent.map(({ to }) => to)).toEqual(['laptop'])
    expect(laptop.told).toEqual([{ seen: true }])
    expect(mini.told).toEqual([])
  })

  it('is still so after the devices started again, on either', async () => {
    await desk.touch(); await laptop.touch(); await desk.touch()
    for (const one of [desk, laptop]) {
      await one.restart()
      expect(where()).toEqual(['desk'])
    }
  })

  it('is heard of a computer whose clock was set back while it was away', async () => {
    await two(60 * 60_000)
    await desk.touch()
    laptop.share.gone('desk')
    desk.share.stop()
    desk.skew = 0
    desk.share = desk.start()
    laptop.share.back('desk')
    await desk.plug()
    await laptop.touch()
    expect(where()).toEqual(['laptop'])
    await desk.touch(true)
    expect([where(), laptop.talks]).toEqual([['desk'], true])
  })

  it('is here as they come back to a computer that slept, at once, though they were at the other meanwhile', async () => {
    await desk.touch()
    // The desk sleeps, and hears nothing of what they do at the laptop.
    cut.add('desklaptop')
    await laptop.touch()
    vi.setSystemTime(Date.now() + 60 * 60_000)
    await laptop.touch()
    vi.setSystemTime(Date.now() + 60 * 60_000)
    // Unlocked, before its network is there: Chief may say welcome back, and waits for nobody.
    sent = []
    await desk.touch()
    expect(desk.share.mayBegin).toBe(true)
    // What it missed is asked for now: a sleep moves the clock and no timer, so the next round may be half a minute away.
    expect(sent.some(({ from, text }) => from === 'desk' && text.includes('"have"'))).toBe(true)
    cut.clear()
    desk.share.back('laptop')
    await quiet()
    // The laptop had the greater number, for something they did an hour before.
    expect(where()).toEqual(['desk'])
  })

  it('is where there is a Pro: one that was unplugged begins no talk, and what they did meanwhile counts when it is back', async () => {
    await desk.touch()
    desk.share.proWent()
    await quiet()
    expect(where()).toEqual(['laptop'])
    await laptop.touch()
    await desk.plug()
    expect(where()).toEqual(['laptop'])
  })

  it('is known again of a word that was lost with the next exchange, and of a computer out of reach nothing is waited for', async () => {
    cut.add('desklaptop')
    await desk.touch()
    // Neither can know better.
    expect(where()).toEqual(['desk', 'laptop'])
    cut.clear()
    await pass(HERE_MS)
    expect(where()).toEqual(['desk'])
    desk.isOn = false
    laptop.share.gone('desk')
    expect(laptop.share.mayBegin).toBe(false)
    await pass(GONE_MS)
    expect(laptop.share.mayBegin).toBe(true)
  })

  // Both computers started together: a talk begun on one was unknown on the other for half a minute.
  it.each([['as it told that', false], ['also where another account signed in here meanwhile', true]] as const)('is told to a Chief that opened while an older answer of its computer was on its way: %s', async (_how, isOther) => {
    const mini = new Computer('mini')
    mini.share.proCame()
    await quiet()
    let give = (): void => {}
    const inner = mini.share as unknown as { say(peer: unknown): Promise<unknown> }, say = inner.say.bind(mini.share)
    vi.spyOn(inner, 'say').mockImplementationOnce(async (peer) => {
      const said = await say(peer)
      await new Promise<void>((go) => { give = go })
      return said
    })
    /** `quiet` waits for what is on its way, and this answer is. */
    const turns = async (): Promise<void> => { for (let n = 0; n < 200; n++) await new Promise((next) => setImmediate(next)) }
    desk.share.back('mini')
    await turns()
    vi.setSystemTime(Date.now() + 5)
    mini.run()
    await turns()
    if (isOther) for (const peer of (desk.share as unknown as { peers: Map<string, { said?: unknown }> }).peers.values()) peer.said = undefined
    give()
    await quiet()
    if (isOther) return expect(desk.lines.filter((line) => /not taken|did not answer/.test(line))).toEqual([])
    sent = []
    await desk.touch(true)
    expect(sent.map(({ to }) => to)).toContain('mini')
    expect(mini.talks).toBe(true)
  })

  it('is nowhere until the others were heard', async () => {
    laptop.isStarting = true
    await pass(1_000)
    const air = new Computer('air')
    await air.plug()
    expect(air.share.mayBegin).toBe(false)
    laptop.isStarting = false
    await pass(FIRST_MS / 2)
    expect(where()).toEqual(['air'])
  })
})

describe('a Pro that is plugged in', () => {
  it('is known to the Chief of every computer, wherever it is, and so is that the last one went', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    await pass(1_000)
    await laptop.plug()
    laptop.share.proWent()
    await quiet()
    // The one that thinks has no Pro of its own any more: there is still one at the desk.
    expect([laptop.thinks, desk.plugged, laptop.plugged]).toEqual([true, true, true])
    desk.share.proWent()
    await quiet()
    expect([desk.plugged, laptop.plugged]).toEqual([false, false])
    desk.share.proCame()
    await quiet()
    expect([desk.plugged, laptop.plugged]).toEqual([true, true])
  })

  it('counts no more once its computer is out of reach, and Chief is told only as it changes', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    await laptop.plug()
    laptop.share.proWent()
    await quiet()
    desk.isOn = false
    laptop.share.gone('desk')
    await pass(10 * 60_000)
    expect(laptop.told.filter((line) => 'plugged' in line)).toEqual([{ plugged: true }, { plugged: false }])
  })

  it('is told to a Chief that starts while none is', async () => {
    const desk = new Computer('desk')
    await desk.plug()
    desk.share.proWent()
    desk.share.chiefWent()
    desk.told.length = 0
    desk.run()
    await quiet()
    expect(desk.plugged).toBe(false)
  })
})

describe('a talk', () => {
  let desk: Computer, laptop: Computer
  beforeEach(async () => {
    [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    await laptop.plug()
    await desk.touch()
  })

  it('is on at one: Chief begins none elsewhere, also where they touch another Pro meanwhile, and looks give way there', async () => {
    desk.share.talks(true)
    await quiet()
    expect(laptop.talks).toBe(true)
    // Something else on the other Pro is no talk: the one that is on goes on.
    await laptop.touch()
    expect([laptop.share.mayBegin, desk.share.mayBegin, desk.overs]).toEqual([false, false, 0])
    desk.share.talks(false)
    await quiet()
    expect([laptop.talks, laptop.share.mayBegin]).toEqual([false, true])
  })

  it('is taken over by a tap on another Pro, and by a tap there again: over here in that moment, and a third knows of one', async () => {
    const mini = new Computer('mini')
    await mini.plug()
    await desk.touch(true)
    await laptop.touch(true)
    expect([desk.overs, laptop.overs]).toEqual([1, 0])
    expect([desk.talks, laptop.talks, mini.talks]).toEqual([true, false, true])
    await desk.touch(true)
    expect([desk.overs, laptop.overs]).toEqual([1, 1])
    desk.share.talks(false)
    await quiet()
    expect([desk.talks, laptop.talks, mini.talks]).toEqual([false, false, false])
  })

  it('is there with all it stands on as soon as it is taken over: what was just said here has not waited for more', async () => {
    await desk.touch(true)
    desk.write('open it tonight?')
    await laptop.touch(true)
    expect(laptop.talk).toEqual(['open it tonight?'])
    expect(laptop.told.findLastIndex((line) => 'shared' in line)).toBeGreaterThan(laptop.told.findLastIndex((line) => 'talks' in line && line.talks))
  })

  it('begun on two in the same moment goes on at one', async () => {
    desk.share.acted(); desk.share.talks(true)
    laptop.share.acted(); laptop.share.talks(true)
    await quiet()
    expect(desk.overs + laptop.overs).toBe(1)
  })

  it('that Chief began is taken over the same way', async () => {
    desk.share.talks(true)
    await quiet()
    await laptop.touch(true)
    expect([desk.overs, laptop.overs]).toEqual([1, 0])
  })

  it('that began while an exchange was on its way is not taken for over by it', async () => {
    let give = (): void => {}
    const say = (desk.share as unknown as { say(peer: unknown): Promise<unknown> }).say.bind(desk.share)
    vi.spyOn(desk.share as unknown as { say(peer: unknown): Promise<unknown> }, 'say').mockImplementationOnce(async (peer) => {
      const said = await say(peer)
      await new Promise<void>((go) => { give = go })
      return said
    })
    desk.share.back('laptop')
    await quiet()
    desk.share.talks(true)
    await quiet()
    expect(laptop.talks).toBe(true)
    give()
    await quiet()
    expect(laptop.talks).toBe(true)
  })

  it('is over for the others when its computer is gone, when its Chief ends, and as they started again', async () => {
    desk.share.talks(true)
    await quiet()
    desk.isOn = false
    laptop.share.gone('desk')
    await pass(GONE_MS)
    expect(laptop.talks).toBe(false)
    desk.isOn = true
    laptop.share.back('desk')
    await quiet()
    expect(laptop.talks).toBe(true)
    desk.share.chiefWent()
    await quiet()
    expect(laptop.talks).toBe(false)
    desk.run()
    desk.share.talks(true)
    await quiet()
    // Its Chief started again: what it was told before is forgotten.
    laptop.told.length = 0
    laptop.run()
    await quiet()
    expect(laptop.talks).toBe(true)
  })
})

describe('a decision', () => {
  const two = async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    await pass(1_000)
    await laptop.plug()
    return { desk, laptop }
  }

  it('is answered on one computer, and the other is told and gives none of its own', async () => {
    const { desk, laptop } = await two()
    expect(await desk.share.take('d1-aaa')).toBe(true)
    await pass(0)
    expect(laptop.told.at(-1)).toEqual({ taken: 'd1-aaa' })
    expect(await laptop.share.take('d1-aaa')).toBe(false)
    expect(await laptop.share.take('d2-aaa')).toBe(true)
    // The same again from where it was answered: a turn that is asked twice.
    expect(await desk.share.take('d1-aaa')).toBe(true)
  })

  it('may be answered anywhere again when the words did not arrive, and not when they did', async () => {
    const { desk, laptop } = await two()
    await desk.share.take('d1-aaa')
    desk.decide('d1-aaa', { sent: [{ agent: 'a', ok: false }] })
    await pass(SOON_MS)
    expect(await laptop.share.take('d1-aaa')).toBe(true)
    await laptop.share.take('d2-aaa')
    laptop.decide('d2-aaa', { how: 'said' })
    await pass(SOON_MS)
    expect(await desk.share.take('d2-aaa')).toBe(false)
  })

  it('waits for no other computer, and is free again when the one that took it says nothing', async () => {
    const { desk, laptop } = await two()
    cut.add('desklaptop')
    const from = Date.now()
    expect(await desk.share.take('d1-aaa')).toBe(true)
    expect(Date.now()).toBe(from)
    cut.clear()
    await laptop.share.take('d3-aaa')
    await pass(0)
    laptop.isOn = false
    expect(await desk.share.take('d3-aaa')).toBe(false)
    await pass(TAKEN_MS)
    expect(await desk.share.take('d3-aaa')).toBe(true)
  })

  describe('that Chief answers for them, in Auto', () => {
    const mode = async (computer: Computer, to: string): Promise<void> => { computer.chief!.write('settings', { mode: to }); computer.share.wrote(); await pass(SOON_MS) }

    it('goes where every other Chief says that nobody answers it there', async () => {
      const { desk, laptop } = await two()
      await mode(desk, 'auto')
      expect(await desk.share.take('d1-aaa', true)).toBe(true)
      await laptop.share.take('d2-aaa')
      expect(await desk.share.take('d2-aaa', true)).toBe(false)
    })
    it.each([['alone', false], ['beside another', true]])('goes at the first try on a computer %s, though what was picked a moment ago is read only then', async (_, isBeside) => {
      const desk = isBeside ? (await two()).desk : new Computer('desk')
      if (!isBeside) await desk.plug()
      await mode(desk, 'auto')
      desk.chief!.write('decisions', { id: 'd1-aaa', t: '', agent: 'a', question: '', spoken: '', why: '', facts: [], options: [], pick: 0 })
      expect(await desk.share.take('d1-aaa', true)).toBe(true)
    })
    it('waits for a computer that gives no answer: they may be answering it there', async () => {
      const { desk } = await two()
      cut.add('desklaptop')
      const taking = desk.share.take('d1-aaa', true)
      await vi.advanceTimersByTimeAsync(TAKE_MS)
      expect(await taking).toBe(false)
      cut.clear()
      expect(await desk.share.take('d1-aaa', true)).toBe(true)
    })
    it('not while they talk with Chief there', async () => {
      const { desk, laptop } = await two()
      await laptop.touch(true)
      expect(await desk.share.take('d1-aaa', true)).toBe(false)
      expect(await desk.share.take('d1-aaa')).toBe(true)
    })
    it('and holds up none of their own words meanwhile, on any computer: those go, and it does not', async () => {
      const { desk, laptop } = await two(), mini = new Computer('mini')
      await mini.plug()
      await mode(desk, 'auto')
      // One is silent, so it still asks as they say it at the other.
      cut.add('deskmini')
      const taking = desk.share.take('d1-aaa', true)
      await vi.advanceTimersByTimeAsync(10)
      expect(await laptop.share.take('d1-aaa')).toBe(true)
      await vi.advanceTimersByTimeAsync(10)
      expect(desk.told).toContainEqual({ taken: 'd1-aaa' })
      await vi.advanceTimersByTimeAsync(TAKE_MS)
      expect(await taking).toBe(false)
    })
    it('not where they went to another mode there a moment ago, which is not known here yet', async () => {
      const { desk, laptop } = await two()
      await mode(desk, 'auto')
      laptop.chief!.write('settings', { mode: 'ask' })
      expect(await desk.share.take('d1-aaa', true)).toBe(false)
      expect(await desk.share.take('d1-aaa')).toBe(true)
      // And the other way round what stands there is the older word.
      await mode(laptop, 'ask')
      desk.chief!.write('settings', { mode: 'auto' })
      expect(await desk.share.take('d3-aaa', true)).toBe(true)
    })
  })

  it('asks nobody where there is no other Chief at work', async () => {
    const desk = new Computer('desk')
    new Computer('mini')
    await desk.plug()
    sent = []
    expect(await desk.share.take('d1-aaa')).toBe(true)
    expect(await desk.share.take('d2-aaa', true)).toBe(true)
    expect(sent).toEqual([])
  })
})

describe('forget', () => {
  const three = async () => {
    const [desk, laptop, mini] = [new Computer('desk'), new Computer('laptop'), new Computer('mini')]
    await desk.plug()
    desk.write('SECRET'); desk.decide('d1-aaa', { question: 'SECRET' }); desk.chief!.writePage('SECRET')
    await pass(1_000)
    for (const one of net) expect(one.all).toContain('SECRET')
    return { desk, laptop, mini }
  }

  it('is done here, then on each other computer, each Chief that ran starts over, and one that is off is named and told later', async () => {
    const { desk, laptop, mini } = await three()
    laptop.run()
    await quiet()
    mini.isOn = false
    expect(await desk.share.forget()).toEqual(['mini'])
    await quiet()
    for (const one of [desk, laptop]) expect(one.all).not.toContain('SECRET')
    expect([desk.starts, laptop.starts, mini.starts]).toEqual([2, 2, 0])
    // Each is told until when: words on their way to an agent are kept beside the folder.
    const { w } = JSON.parse(readFileSync(join(desk.folder, 'book.json'), 'utf8')).forgot
    for (const one of [desk, laptop]) expect([...new Set(one.untils)]).toEqual([w])
    expect(mini.all).toContain('SECRET')
    // It comes back with all of it, and asks first.
    mini.isOn = true
    await mini.plug()
    await quiet(); await pass(AGAIN_MS)
    for (const one of net) expect(one.all).not.toContain('SECRET')
    expect([desk, laptop].map(({ talk }) => talk)).toEqual([[], []])
    expect([...new Set(mini.untils)]).toEqual([w])
    // Life goes on.
    desk.write('new')
    await pass(SOON_MS)
    for (const one of net) expect(one.talk).toEqual(['new'])
  })

  it('said where no Chief is at work waits for the one that was off, also after the devices started again, and then waits no more', async () => {
    const { desk, laptop, mini } = await three()
    mini.isOn = desk.isOn = false
    expect(laptop.share.isWaiting).toBe(false)
    expect((await laptop.share.forget()).sort()).toEqual(['desk', 'mini'])
    expect([laptop.share.isWaiting, laptop.starts]).toEqual([true, 0])
    laptop.share.stop()
    laptop.share = laptop.start()
    laptop.share.resume()
    expect(laptop.share.isWaiting).toBe(true)
    for (const one of [mini, desk]) {
      one.isOn = true
      laptop.share.back(one.id)
      await quiet()
      expect(one.all).not.toContain('SECRET')
    }
    expect(desk.starts).toBe(2)
    expect(laptop.share.isWaiting).toBe(false)
  })

  it('names no computer whose Harness is from before this: nothing was ever kept there', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    laptop.isOld = true
    expect(await desk.share.forget()).toEqual([])
    expect(desk.share.isWaiting).toBe(false)
  })

  it('is no more than a word to a computer that has done it', async () => {
    const { desk, laptop } = await three()
    laptop.run()
    await quiet()
    await desk.share.forget()
    await quiet(); await pass(AGAIN_MS * 2)
    expect([desk.starts, laptop.starts]).toEqual([2, 2])
  })

  it('is told to be tried again when a file cannot be deleted, and Chief reads nothing of it until it is', async () => {
    if (process.platform === 'win32') return
    const { desk } = await three(), held = join(desk.folder, 'events')
    mkdirSync(held)
    writeFileSync(join(held, 'x'), 'SECRET')
    chmodSync(held, 0o500)
    // Chief's own process cannot start on it either.
    await expect(desk.share.forget()).rejects.toThrow()
    expect(desk.chief).toBeNull()
    chmodSync(held, 0o700)
    await desk.share.forget()
    expect(desk.all).not.toContain('SECRET')
  })
})

describe('forget, where the network was away and both went on', () => {
  /** [laptop] is out of reach while they say forget at [desk], and goes on. */
  const parted = async (before: (desk: Computer, laptop: Computer) => void, meanwhile: (laptop: Computer) => void): Promise<Computer[]> => {
    const desk = await new Computer('desk').plug(), mini = new Computer('mini'), laptop = await new Computer('laptop').plug()
    before(desk, laptop)
    await pass(SOON_MS + 100)
    // A Chief that thinks keeps its own page: only the copy has the laptop's.
    for (const one of [laptop, mini]) expect(one.all).toContain('SECRET')
    cut.add('desklaptop').add('minilaptop')
    const over = desk.share.forget()
    await pass(20_000)
    await over
    meanwhile(laptop)
    await pass(1_000)
    cut.clear()
    laptop.share.back('mini'); laptop.share.back('desk')
    await pass(2_000)
    desk.share.back('laptop')
    await pass(AGAIN_MS + 5_000)
    return [desk, laptop, mini]
  }
  it('takes no decision from before that was answered since', async () => {
    for (const one of await parted((desk) => desk.decide('d1-abc', { question: 'SECRET' }), (laptop) => laptop.decide('d1-abc', { question: 'SECRET', how: 'said' }))) expect(one.all).not.toContain('SECRET')
  })
  it('no rule from before that was dropped since, and what they said since that is new', async () => {
    const rule = (one: Computer, words: string, kept: boolean): void => { one.chief!.write('rules', { t: '', rule: words, kept }); one.share.wrote() }
    for (const one of await parted((desk) => rule(desk, 'SECRET', true), (laptop) => { rule(laptop, 'SECRET', false); rule(laptop, 'Be brief', true) })) {
      expect(one.all).not.toContain('SECRET')
      expect(one.file('rules')).toContain('Be brief')
    }
  })
  it('and no page with something from before', async () => {
    const page = (one: Computer, text: string): void => { one.chief!.writePage(`## Shop\n- SECRET (29 Dec 09:00)\n${text}`); one.share.wrote() }
    for (const one of await parted((_, laptop) => page(laptop, ''), (laptop) => page(laptop, '- New (29 Dec 10:01)\n'))) expect(one.all).not.toContain('SECRET')
  })
  it('that broke off between the folder and the words on their way does those as it starts again', async () => {
    const desk = await new Computer('desk').plug()
    desk.write('SECRET')
    await quiet()
    desk.share.stop()
    new Book(desk.folder).forget()
    await desk.restart()
    expect(desk.untils).toEqual([desk.chief!.forgot!.w])
  })
})

it('talk past its month goes also from a computer that only has a copy, and hears of nobody any more', async () => {
  const desk = await new Computer('desk').plug(), mini = new Computer('mini')
  desk.write('SECRET')
  await pass(1_000)
  expect(mini.file('talk')).toContain('SECRET')
  desk.isOn = false
  desk.share.stop(); mini.share.stop()
  mini.share = mini.start()
  mini.share.resume()
  for (let day = 0; day < TALK_DAYS + 2; day++) await vi.advanceTimersByTimeAsync(86_400_000)
  await quiet()
  expect(mini.file('talk')).not.toContain('SECRET')
})

describe('the journal', () => {
  const texts = (one: Computer): string[] => one.file('journal').split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { text: string }).text)
  it('has nothing twice where the page came behind a long backlog', async () => {
    const desk = await new Computer('desk').plug(), laptop = new Computer('laptop'), notes = await openNotes({ book: desk.chief!, log: () => {} }), at = stamp(Date.now())
    // More than a request has room for behind the rest.
    const facts = Array.from({ length: 24 }, (_, i) => `${i} `.padEnd(200, 'x'))
    notes.writePage([0, 1, 2, 3].map((n) => `## Project ${n}\n${facts.slice(n * 6, n * 6 + 6).map((fact) => `- ${fact} (${at})\n`).join('')}`).join('\n'))
    for (let i = 0; i < 2; i++) { desk.share.wrote(); await pass(1_000) }
    expect(new Book(laptop.folder).page()!.text).toContain(facts[23])
    laptop.isOn = false
    for (let i = 0; i * 30_000 < 2 * PAGE_BYTES; i++) desk.decide(`d${i}-abc`, { question: `${i}`.padEnd(30_000, 'q') })
    notes.writePage(`## Shop\n- New (${at})\n`)
    desk.share.wrote()
    await pass(1_000)
    laptop.isOn = true
    desk.share.back('laptop')
    await pass(AGAIN_MS + 6_000)
    for (const one of [desk, laptop]) expect(texts(one).sort()).toEqual([...facts].sort())
    expect(new Book(laptop.folder).page()!.text).toContain('New')
  })
  it('keeps no fact from before a forgetting that left the page after it: no other computer would take it, and it would be given each time', async () => {
    const desk = await new Computer('desk').plug(), laptop = await new Computer('laptop').plug(), over = desk.share.forget()
    await pass(20_000)
    await over
    const notes = await openNotes({ book: laptop.chief!, log: () => {} })
    notes.writePage(`## Shop\n- SECRET (${stamp(Date.now() - 3 * 3_600_000)})\n`)
    notes.writePage(`## Shop\n- New (${stamp(Date.now())})\n`)
    laptop.share.wrote()
    await pass(5_000)
    expect([laptop, desk].map((one) => one.file('journal'))).toEqual(['', ''])
  })
})

describe('what is not a Chief\'s', () => {
  it('a Chief of before the journal is given none of it, and all else', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    const { journal: _, ...have } = none(), folder = new Book(laptop.folder)
    await desk.plug()
    desk.chief!.write('journal', { at: new Date().toISOString(), project: 'Shop', text: 'The cart was broken' }); desk.write('one')
    await pass(SOON_MS)
    const { chief } = await desk.share.heard('laptop', { me: folder.me, have, base: have }) as { chief: { pack: string; more?: true } }
    const pack = JSON.parse(gunzipSync(Buffer.from(chief.pack, 'base64')).toString('utf8')) as { lines: Record<string, string[]> }
    expect([pack.lines.talk!.length, pack.lines.journal, chief.more]).toEqual([1, [], undefined])
  })

  it('one that could not answer yet as it began is asked again, without its coming back', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    laptop.isOld = true
    await desk.plug()
    desk.write('one')
    laptop.isOld = false
    await pass(60_000)
    expect(laptop.talk).toEqual(['one'])
  })

  it('a Harness from before this is asked less and less often, and at once when it is next back', async () => {
    const [desk, laptop] = [new Computer('desk'), new Computer('laptop')]
    laptop.isOld = true
    await desk.plug()
    desk.write('one')
    await pass(AGAIN_MS * 2)
    expect(sent.length).toBeLessThan(14)
    expect(desk.lines).toEqual(['[chief] share: a computer has no Chief to share with'])
    laptop.isOld = false
    desk.share.back('laptop')
    await quiet()
    expect(laptop.talk).toEqual(['one'])
  })

  it.each([
    ['nothing', undefined], ['a word', 'chief'], ['no letters', { have: {} }], ['letters that are a path', { me: '../../..' }],
    ['a decision taken with no time', { me: 'aaaaaaaa', take: { id: 'd1' } }], ['a decision with a name too long', { me: 'aaaaaaaa', take: { id: 'd'.repeat(50), w: '2026-12-29T03:00:00.000Z' } }],
  ])('refuses %s', async (_what, payload) => {
    const desk = new Computer('desk')
    expect(await desk.share.heard('laptop', payload)).toEqual({ error: 'BAD_REQUEST' })
  })

  it('takes nothing out of a pack that is broken, or that opens to more than it may', async () => {
    const desk = new Computer('desk'), { gzipSync } = await import('node:zlib')
    for (const pack of ['no pack', gzipSync('no json').toString('base64'), gzipSync(' '.repeat(5 * 1024 * 1024)).toString('base64')]) {
      expect(await desk.share.heard('laptop', { me: 'aaaaaaaa', have: {}, base: {}, pack })).toEqual({ error: 'NOT_TAKEN' })
    }
    expect(await desk.share.heard('laptop', { me: 'aaaaaaaa', pack: gzipSync('{"lines":{"talk":[1,{}]},"page":{"w":1}}').toString('base64') })).toMatchObject({ chief: { me: expect.any(String) } })
    expect(desk.talk).toEqual([])
  })

  it('leaves no timer once stopped', async () => {
    const [desk] = [new Computer('desk'), new Computer('laptop')]
    await desk.plug()
    desk.write('one')
    desk.share.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('a decision that was answered here is given to no other computer, also after the devices process started again', async () => {
  const one = new Computer('one')
  new Book(one.folder).write('decisions', { id: 'd1-abc', t: '', agent: 'a', question: '', spoken: 'It says "how":"said" to d2-abc', why: '', facts: [], options: [], how: 'said' })
  const w = new Date(Date.now() + 1_000).toISOString()
  expect(await one.share.heard('two', { me: 'zzzzzzzz', take: { id: 'd1-abc', w } })).toEqual({ ok: false })
  expect(await one.share.heard('two', { me: 'zzzzzzzz', take: { id: 'd2-abc', w } })).toEqual({ ok: true })
})

it('a Chief whose clock is ahead has thought about nothing that is still to come', async () => {
  const one = new Computer('one'), nothing = { decisions: {}, talk: {}, rules: {}, settings: {}, quiet: {}, journal: {} }
  const other = new Computer('two')
  await one.share.heard(other.id, { me: 'zzzzzzzz', have: nothing, base: nothing, to: new Date(Date.now() + 3_600_000).toISOString() })
  await one.plug()
  const line = one.told.findLast((told): told is { thinks: boolean; from?: string } => 'thinks' in told)!
  expect(Date.parse(line.from!)).toBeLessThanOrEqual(Date.now())
})
