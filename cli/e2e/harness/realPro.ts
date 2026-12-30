/**
 * A Harness Pro that is one: its real firmware, built for this computer (devices/harness-pro/firmware/test/pro_sim.sh), in real time on
 * a port of its own, with a person's finger and voice. Everything behind the port is the story's (ChiefWorld): the real daemon, devices
 * and Chief process. `ChiefPro` plays the firmware by chief.md; this one says what the firmware does.
 *
 * `PRO_SIM`, or `sim`, names the program. Another version of the firmware is another program: with a `version` it takes an image over the
 * cable, and starts again with the one of [images] by that version, as after an update.
 * `PRO_SENDS`: what the last of a recording takes to go out, in ms, as on the board.
 */
import { spawn, type ChildProcessByStdio, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { CableDecoder, CableType } from '../../src/cable/cableFrame.js'
import { wordsIn } from './chiefRelay.js'
import type { ChiefWorld } from './chiefWorld.js'
import { Talkers, type Room, type Spoken } from './room.js'

export interface Glass {
  dark: boolean; mic: boolean; talk: boolean; light: 'listens' | 'thinks' | 'speaks' | 'rests'; page: string; note: string; lit: string; volume: number
  hits: Array<{ action: string; x: number; y: number; w: number; h: number; id: string }>
  rows: Array<{ id: string; y: number; green: boolean }>
  /** The agent whose line of Live they are on, '' none, and the green tiles. */
  line: string; news: string[]
}
/** A clip of Chief's on this Pro. [began]: when the light first spoke it, 0 never. [ended], [ok]: when the Pro said what came of it, and whether it was heard whole. */
export interface Clip { id: number; text: string; began: number; ended: number; ok: boolean }
interface Answer { tx: string[]; screen?: Glass; fault: unknown; restart?: string }
type Message = { t: string; [key: string]: unknown }

const here = dirname(fileURLToPath(import.meta.url))
const BLOCK_MS = 10, BLOCK = 320
/** How loud they speak. */
const LEVEL = 4_000
const LATE_MS = 150
/** No more of a recording in one frame of the cable than it holds, however late this computer is. */
const STEP_MOST_MS = 100
const DULL = /^(ping|pong|hello|welcome|log|ack|chief\.ack|stats|clock|agents?|agents\..*|apps|usage|swarms?|settings.*|needs.*|notif.*|unread|counts|machines?|machines\..*|models)$/

export class RealPro {
  readonly heard: Clip[] = []
  readonly frames: Array<{ at: number; from: 'pro' | 'computer'; m: Message }> = []
  readonly log: string[] = []
  /** When its sound came late, and by how much: this computer stood still, and what is measured then says nothing. */
  readonly late: Array<{ at: number; ms: number }> = []
  screen: Glass = { dark: false, mic: false, talk: false, light: 'rests', page: 'off', note: '', lit: '', volume: 0, hits: [], rows: [], line: '', news: [] }
  private readonly from = Date.now()
  private zero = Date.now()   // when this start of its firmware was
  private t = 0
  private proc!: ChildProcessByStdio<Writable, Readable, null>
  private waits: Array<(answer: Answer) => void> = []
  private starts = 0
  private port: { bridge: ChildProcessWithoutNullStreams; path: string } | null = null
  private rx: Buffer[] = []
  private finger: Array<[down: number, x: number, y: number, at: number]> = []
  private button: 'press' | undefined
  private voice: Spoken[] = []
  /** Who else is heard there, and what sounds on and on. */
  private room: { of: Room; talkers: Talkers; voice: Spoken[] } | undefined
  private clips = new Map<number, { clip: Clip; pcm: Buffer }>()
  /** The computer sleeps: the port is there and has its power, and nobody drives it. */
  isStill = false
  private isClosed = false
  private running: Promise<void> = Promise.resolve()

  /** What it runs, and since when that is new to it: none where it takes no image. */
  version: string | undefined
  private isNew = false
  private constructor(private readonly world: ChiefWorld, private sim: string, private readonly images: Record<string, string>) {}

  static async open(world: ChiefWorld, { sim = process.env.PRO_SIM, version, images = {} }: { sim?: string; version?: string; images?: Record<string, string> } = {}): Promise<RealPro> {
    if (!sim) throw new Error('PRO_SIM names no program: build one with devices/harness-pro/firmware/test/pro_sim.sh')
    const pro = new RealPro(world, sim, images)
    pro.version = version
    pro.start()
    pro.running = pro.runs()
    return pro
  }
  async close(): Promise<void> {
    if (this.isClosed) return
    await this.unplug()
    this.isClosed = true
    await this.running
    this.proc.stdin.end()
  }

  // ── its power and its cable ───────────────────────────────────────────────────────────────────────────────────

  /** Its firmware starts, and knows nothing of before. */
  private start(): void {
    this.proc = spawn(this.sim, [`random=${++this.starts * 0x1000}`, ...(process.env.PRO_SENDS ? [`sends=${process.env.PRO_SENDS}`] : []), ...(this.version ? [`version=${this.version}`] : []), ...(this.isNew ? ['updated'] : [])], { stdio: ['pipe', 'pipe', 'inherit'] })
    this.isNew = false
    // What was asked of the one before is that one's to answer.
    const waits: Array<(answer: Answer) => void> = this.waits = []
    createInterface({ input: this.proc.stdout }).on('line', (line) => waits.shift()?.(JSON.parse(line) as Answer))
    this.proc.on('exit', (code) => { for (const wait of waits.splice(0)) wait({ tx: [], fault: `exit ${code}` }) })
    this.zero = Date.now()
    this.t = 0
    this.finger = []
  }
  /** Into the story's computer: a cable is what gives it its power, so it starts. */
  async plug(): Promise<void> {
    this.note('= plugged in')
    if (this.starts > 1 || this.t > 0) { this.proc.stdin.end(); this.start() }
    const path = join(tmpdir(), `e2e-pro-${randomUUID()}`), bridge = spawn('python3', [join(here, 'ptyBridge.py'), path], { stdio: ['pipe', 'pipe', 'pipe'] })
    await new Promise<void>((resolve, reject) => {
      bridge.stderr.on('data', (chunk: Buffer) => { if (chunk.toString().includes(path)) resolve() })
      bridge.once('exit', (code) => reject(new Error(`the pseudo-terminal ended (${code})`)))
    })
    const decoder = new CableDecoder()
    bridge.stdout.on('data', (chunk: Buffer) => {
      if (this.port?.bridge !== bridge) return
      this.rx.push(chunk)
      decoder.feed(chunk, ({ type, payload }) => this.tells('computer', type, Buffer.from(payload)))
    })
    this.port = { bridge, path }
    writeFileSync(this.world.desk.dials, JSON.stringify([{ serial: 'E2E-REAL-PRO', path }]))
  }
  /** The image is over, and it starts with it: its port goes, and is there again two seconds later. */
  private async updated(version: string): Promise<void> {
    this.note(`= starts again with ${version}`)
    this.version = version
    this.isNew = true
    this.sim = this.images[version] ?? this.sim
    await this.unplug()
    await sleep(2_000)
    await this.plug()
  }
  async unplug(): Promise<void> {
    const { port } = this
    if (!port) return
    this.note('= unplugged')
    writeFileSync(this.world.desk.dials, '[]')
    this.port = null
    this.rx = []
    rmSync(port.path, { force: true })
    const exited = new Promise<void>((done) => port.bridge.once('exit', () => done()))
    port.bridge.stdin.end()
    const timer = setTimeout(() => port.bridge.kill('SIGKILL'), 3_000)
    await exited
    clearTimeout(timer)
  }

  // ── the person ────────────────────────────────────────────────────────────────────────────────────────────────

  private touch(down: number, x: number, y: number, ms: number): void { this.finger.push([down, x, y, Date.now() + ms]) }
  /** On the light, or where they aim. */
  tap(x = 360, y = 354): void { this.note(`> a tap at ${x}, ${y}`); this.touch(1, x, y, 0); this.touch(0, x, y, 80) }
  /** On what does [action]: `decision` a row, `follow` a tile of Live. */
  tapOn(action: string, id?: string): void {
    const hit = this.screen.hits.find((one) => one.action === action && (id === undefined || one.id === id))
    if (!hit) throw new Error(`nothing on ${this.screen.page} does ${action} ${id ?? ''}: ${JSON.stringify(this.screen.hits)}`)
    this.tap(hit.x + (hit.w >> 1), hit.y + (hit.h >> 1))
  }
  hold(ms = 1_400): void { this.note('> a hold'); this.touch(1, 360, 354, 0); this.touch(1, 363, 355, 600); this.touch(0, 362, 353, ms) }
  /** DECISIONS lies left of the light, LIVE right of it: a finger that goes left brings what lies right. */
  swipe(to: 'left' | 'right'): void {
    this.note(`> a swipe ${to}`)
    const [from, end] = to === 'left' ? [610, 110] : [110, 610]
    this.touch(1, from, 330, 0); this.touch(1, 360, 330, 80); this.touch(0, end, 330, 160)
  }
  side(): void { this.note('> the side button'); this.button = 'press' }
  /** They say [words] into whatever microphone is open. Over with the last word. [part]: only that one of what stands between " … ", each a go of its own, as long as it takes. [softer]: its last few words, at that part of their loudness. */
  async says(words: string, part?: number, softer?: { last: number; to: number }): Promise<void> {
    this.world.backend.speech = words
    const now = part === undefined ? words : words.split(' … ')[part]!
    this.note(`> they say "${now}"`)
    let at = Date.now() + 40
    // Each word carries its number in the sound itself, and the recognizer hears just those that a recording has (fakeBackend.ts).
    const all = now.split(/\s+/)
    for (const [i, word] of all.entries()) { this.voice.push({ from: at, to: at + 260, word: this.world.backend.numbered.push(word) - 1, level: softer && i >= all.length - softer.last ? LEVEL * softer.to : LEVEL }); at += 320 }
    await sleep(at - 60 - Date.now())
  }
  /** From now on that is heard beside them, or nothing. */
  sounds(of?: Room): void { this.room = of && { of, talkers: new Talkers(of, Date.now(), (word) => this.world.backend.numbered.push(word) - 1), voice: [] } }
  /** They stop in the middle of a word. */
  stops(): void { this.voice = [] }

  // ── its clock, which is this computer's ───────────────────────────────────────────────────────────────────────

  private cmd(command: Record<string, unknown>): Promise<Answer> {
    return new Promise((resolve) => { this.waits.push(resolve); this.proc.stdin.write(`${JSON.stringify(command)}\n`) })
  }
  private sound(at: number, ms: number): string {
    const pcm = Buffer.alloc(ms / BLOCK_MS * BLOCK)
    if (this.room) this.room.voice.push(...this.room.talkers.until(at + ms))
    for (let i = 0; i < pcm.length / 2; i++) {
      const now = at + i / 16, isNow = ({ from, to }: Spoken): boolean => from <= now && now < to, own = this.voice.find(isNow), others = this.room?.voice.filter(isNow) ?? []
      // The recognizer makes out who is loudest; the ear hears all of it.
      const said = [...(own ? [own] : []), ...others].sort((a, b) => b.level - a.level)[0], k = i % (BLOCK / 2)
      const sum = i * 7 % 5 * 8 - 16 + (own ? (i % 40 < 20 ? -own.level : own.level) : 0) + others.reduce((all, { level }, n) => all + level * Math.sin(6.2832 * (150 + 60 * n) * i / 16_000 + n), 0) + (this.room?.of.noise?.(Math.round(now * 16)) ?? 0)
      const v = Math.max(-32_000, Math.min(32_000, Math.round(sum)))
      pcm.writeInt16LE(k < 16 ? (v & ~1) | (said?.word ?? 0) >> k & 1 : v, i * 2)
    }
    this.voice = this.voice.filter(({ to }) => to > at)
    if (this.room) this.room.voice = this.room.voice.filter(({ to }) => to > at)
    return pcm.toString('base64')
  }
  private async runs(): Promise<void> {
    while (!this.isClosed) {
      const { proc, zero } = this, due = Math.floor((Date.now() - zero) / BLOCK_MS) * BLOCK_MS, ms = Math.min(STEP_MOST_MS, due - this.t)
      if (ms <= 0) { await sleep(Math.max(1, zero + this.t + BLOCK_MS - Date.now())); continue }
      if (due - this.t > LATE_MS) this.late.push({ at: Date.now(), ms: due - this.t })
      const at = this.t += ms
      const points = this.finger.filter(([, , , when]) => when <= zero + at)
      this.finger = this.finger.filter(([, , , when]) => when > zero + at)
      const rx = this.isStill ? [] : this.rx.splice(0), { button } = this
      this.button = undefined
      const answer = await this.cmd({
        at, host: this.port !== null && !this.isStill, ...(this.screen.mic && { pcm: this.sound(zero + at - ms, ms) }), ...(rx.length && { rx: Buffer.concat(rx).toString('base64') }),
        ...(points.length && { touch: points.map(([down, x, y, when]) => [down, x, y, Math.max(0, when - zero)]) }), ...(button && { button }),
      })
      // It was started again meanwhile.
      if (proc !== this.proc || !this.port && answer.restart) continue
      if (answer.fault) throw new Error(`the firmware: ${JSON.stringify(answer.fault)}`)
      if (answer.restart) { void this.updated(answer.restart); continue }
      if (answer.screen) this.sees(answer.screen)
      // A dark glass draws nothing, so what is on it is asked for.
      else if (at % 200 < ms) {
        const now = await this.cmd({ screen: true }) as unknown as Glass
        if (proc !== this.proc) continue
        this.sees(now)
      }
      for (const frame of answer.tx) {
        const raw = Buffer.from(frame, 'base64')
        new CableDecoder().feed(raw, ({ type, payload }) => this.tells('pro', type, Buffer.from(payload)))
        if (this.port?.bridge.stdin.writable) this.port.bridge.stdin.write(raw)
      }
    }
  }

  /** Whatever was begun to be said on this Pro, also what still sounds, oldest first. */
  voices(): Clip[] { return [...this.heard, ...[...this.clips.values()].map(({ clip }) => clip)] }

  // ── what is seen and heard ────────────────────────────────────────────────────────────────────────────────────

  note(line: string): void { this.log.push(`${((Date.now() - this.from) / 1_000).toFixed(2).padStart(7)} ${line}`) }
  private sees(now: Glass): void {
    const was = this.screen, tell = (s: Glass): string => [s.page, s.light, s.mic && (s.note ? `note to ${s.note}` : 'mic'), s.talk && 'talk', s.line && `line ${s.line}`, s.news?.length && `${s.news.length} green`, s.lit && `lit ${s.lit}`, s.dark && 'dark'].filter(Boolean).join(' ')
    this.screen = now
    if (now.light === 'speaks' && !now.dark) {
      const last = [...this.clips.values()].at(-1)?.clip
      if (last && !last.began) last.began = Date.now()
    }
    if (tell(was) !== tell(now)) this.note(`      glass: ${tell(now)}`)
  }
  private tells(from: 'pro' | 'computer', type: number, payload: Buffer): void {
    if (type === CableType.Pcm) {
      if (from === 'pro') return
      const held = this.clips.get(payload.readUInt32LE(0)), offset = payload.readUInt32LE(4), pcm = payload.subarray(12)
      if (!held) return
      if (held.pcm.length < offset + pcm.length) held.pcm = Buffer.concat([held.pcm, Buffer.alloc(offset + pcm.length - held.pcm.length)])
      pcm.copy(held.pcm, offset)
      return
    }
    if (type !== CableType.Json) return
    const m = JSON.parse(payload.toString('utf8')) as Message
    this.frames.push({ at: Date.now(), from, m })
    if (!DULL.test(m.t)) this.note(`${from === 'pro' ? '      Pro' : '  computer'} ${JSON.stringify(m).slice(0, 200)}`)
    if (m.t === 'chief.say' && !this.clips.has(m.id as number)) {
      const clip: Clip = { id: m.id as number, text: '', began: 0, ended: 0, ok: false }
      this.clips.set(clip.id, { clip, pcm: Buffer.alloc(0) })
    }
    if (m.t === 'chief.played' && from === 'pro') {
      const held = this.clips.get(m.id as number)
      if (!held) return
      this.clips.delete(held.clip.id)
      Object.assign(held.clip, { text: wordsIn(held.pcm), ended: Date.now(), ok: m.ok === true })
      this.heard.push(held.clip)
      this.note(`    ${held.clip.ok ? 'heard' : 'cut off'}: "${held.clip.text}"`)
    }
  }
}
