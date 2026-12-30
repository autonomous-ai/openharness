// A Pro and its computer, both real: the Pro's firmware (pro_sim.c) and the computer's cable code (cli/src/cable) at the two ends of one
// wire, byte for byte and on one clock. Only what lies beyond them is played here: a person with a finger and a voice, the recognizers, and
// a Chief that says what a test has him say. Every other test plays one of the two ends by docs/chief.md.
//
// Each word they say carries its number in the sound itself, so what the microphone sent is what the recognizer makes out, word by word.
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { vi } from 'vitest'
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws'

import { CableDecoder, CableType } from '../../../../cli/src/cable/cableFrame.js'
import { CableSession, type CableHost, type CablePort } from '../../../../cli/src/cable/cableSession.js'
import { ChiefDesk } from '../../../../cli/src/cable/chiefPro.js'
import { DialLog } from '../../../../cli/src/cable/dialLog.js'
import type { AppList } from '../../../../cli/src/cable/hosts/types.js'
import type { ChiefLine, ChiefRow, VoiceAccess } from '../../../../cli/src/chief/types.js'

export class Broken extends Error {}

/** What the glass shows, as pro_sim tells it. */
export interface Screen {
  dark: boolean; mic: boolean; talk: boolean; light: string; page: string; note: string; lit: string
  /** The agent whose line of Live they are on. */
  line: string
  /** The green tiles. */
  news: string[]
  hits: Array<{ action: string; x: number; y: number; w: number; h: number; id: string }>
  /** What is drawn, in its order; words have a text. */
  runs: Array<{ text?: string }>
}
interface Answer { tx: string[]; screen?: Screen; fault: unknown }

const STEP_MS = 10
const BLOCK = 320   // ten milliseconds of the microphone
const QUIET_FRAMES = /"t":"(hello|pong|ping|log|ack|chief\.ack|stats|clock|agents|agent|apps|usage|swarms|settings|needs|notif|unread|counts|machines|models)/

function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** Every promise that waits on nothing but the two ends has run. */
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)) }

/** Seven people who speak at other desks, for six seconds that come again and again: it hums, and is never quiet. */
function crowd(): Int16Array {
  const r = seeded(3), out = new Float64Array(16_000 * 6)
  for (let who = 0; who < 7; who++) {
    const pitch = Math.round((95 + 135 * r()) * 6) / 6, pace = Math.round((3.2 + 1.8 * r()) * 6) / 6, shift = 6 * r()
    for (let i = 0; i < out.length; i++) {
      const at = i / 16_000, loud = Math.max(0, Math.sin(6.2832 * pace * at + shift) + 0.35), a = 6.2832 * pitch * at
      out[i]! += loud * (Math.sin(a) + 0.7 * Math.sin(3 * a + 1) + 0.5 * Math.sin(7 * a))
    }
  }
  const rms = Math.sqrt(out.reduce((sum, v) => sum + v * v, 0) / out.length)
  return Int16Array.from(out, (v) => v / rms * 1_190)
}

/** The firmware, one command and one answer a line. [start]: how often it has started before, as no recording gets a number twice. */
class Firmware {
  private readonly proc: ChildProcessByStdio<Writable, Readable, null>
  private readonly waits: Array<(answer: Answer) => void> = []
  constructor(start: number) {
    this.proc = spawn(process.env.PRO_SIM!, [`random=${(start + 1) * 0x1000}`], { stdio: ['pipe', 'pipe', 'inherit'] })
    createInterface({ input: this.proc.stdout }).on('line', (line) => this.waits.shift()?.(JSON.parse(line) as Answer))
    this.proc.on('exit', (code) => { for (const wait of this.waits.splice(0)) wait({ tx: [], fault: `exit ${code}` }) })
  }
  cmd(command: Record<string, unknown>): Promise<Answer> {
    return new Promise((resolve) => { this.waits.push(resolve); this.proc.stdin.write(`${JSON.stringify(command)}\n`) })
  }
  stop(): void { this.proc.stdin.end() }
}

/** What the recording [pcm] holds: each word's number, and in how many blocks it is. [heard]: what was in the [before] blocks before it. */
function numbersIn(pcm: Buffer, before = 0, heard: Array<{ word: number; blocks: number; last: number }> = []): Array<{ word: number; blocks: number; last: number }> {
  for (let at = 0; at + BLOCK <= pcm.length; at += BLOCK) {
    let word = 0
    for (let i = 0; i < 16; i++) word |= (pcm.readInt16LE(at + i * 2) & 1) << i
    if (!word) continue
    const same = heard.find((one) => one.word === word)
    const last = before + at / BLOCK
    if (same) { same.blocks++; same.last = last } else heard.push({ word, blocks: 1, last })
  }
  return heard
}

const OURS = ['a1', 'a2', 'a3'].map((id) => ({ id, name: `agent ${id}`, engine: 'claude' }))

export class World {
  readonly r: () => number
  private starts = 0
  private pro = new Firmware(this.starts)
  private zero = 0   // when this Pro started, on the world's clock
  t = 0
  screen: Screen = { dark: false, mic: false, talk: false, light: 'rests', page: 'off', note: '', line: '', lit: '', news: [], hits: [], runs: [] }
  readonly log: string[] = []
  readonly counts: Record<string, number> = {}
  private todo: Array<{ at: number; n: number; go: () => void }> = []
  private n = 0

  // The two ends of the wire
  desk!: ChiefDesk
  session!: CableSession
  private out: Array<{ bytes: Buffer; done: () => void }> = []
  private onData: ((chunk: Buffer) => void) | undefined
  private onClosed: ((why: string) => void) | undefined
  private readonly folder = mkdtempSync(join(tmpdir(), 'real-cable-'))
  private readonly recognizers = new WebSocketServer({ host: '127.0.0.1', port: 0, handleProtocols: (protocols) => [...protocols][0] ?? false })
  isPlugged = false
  isLocked = false
  /** Harness runs, and Chief's process in it. */
  isUp = false
  isThere = true
  /** Frames of the computer's that are damaged on their way, by what they say. */
  damages: (frame: string) => boolean = () => false
  /** Damaged bytes: since when one is not made up for. */
  private hurtAt = -Infinity
  mayHurt = false

  // Chief
  /** What Chief does with a line from the Pro. */
  hears: (line: ChiefLine) => void = () => {}
  readonly lines: ChiefLine[] = []
  rows: ChiefRow[] = []
  /** Clips that were taken, and not told yet what came of them. */
  readonly taken = new Set<number>()
  readonly atAgents: Array<{ agentId: string; text: string }> = []
  /** Agents in other apps of the computer than Tim, beside its own three. */
  others: Array<{ id: string; app: string }> = []
  /** The agents whose pane came up on the computer. */
  readonly focused: string[] = []

  // The person
  private finger: Array<[down: number, x: number, y: number, at: number]> = []
  button: 'press' | undefined
  private voice: Array<{ from: number; to: number; word: number; level: number }> = []
  /** Every word they ever said, by its number, and into whose microphone: the light's, that of an agent's line, nobody's, or more than one. */
  readonly words: string[] = ['']
  readonly into: Array<string | undefined> = [undefined]
  /** How loud they speak. The Pro's own ear misses a low voice. */
  level = 4_000
  private readonly office: Int16Array | undefined
  /** How long the recognizer takes for the last of their words. It says nothing before that where it is set. */
  slowMs: number | undefined
  /** How likely Chief's model takes it to be that they were through, by what they had said at their pause, and how long it reads. As a rule they were. */
  reads: (text: string) => number | undefined = () => 1
  readMs = 300
  /** And how long after their pause Chief has what comes next. */
  readyMs = 900
  private pausedIn: string | undefined
  private busy = 0   // recognizers, and a Chief, that are at it

  constructor(seed: number, private readonly kind: { isLossy?: boolean; isLoud?: boolean } = {}) {
    this.r = seeded(seed)
    if (kind.isLoud) this.office = crowd()
    this.recognizers.on('connection', (socket) => this.recognizes(socket))
  }
  stop(): void {
    if (this.isUp) { this.desk.stop(); void this.session.stop() }
    this.recognizers.close()
    this.pro.stop()
  }

  int(from: number, to: number): number { return from + Math.floor(this.r() * (to - from + 1)) }
  is(chance: number): boolean { return this.r() < chance }
  one<T>(of: readonly T[]): T | undefined { return of[Math.floor(this.r() * of.length)] }
  count(what: string): void { this.counts[what] = (this.counts[what] ?? 0) + 1 }
  note(line: string): void { this.log.push(`${(this.t / 1000).toFixed(2).padStart(8)} ${line}`) }
  later(ms: number, go: () => void): void { this.todo.push({ at: this.t + ms, n: this.n++, go }) }
  works(ms: number, go: () => void): void { this.busy++; this.later(ms, () => { this.busy--; go() }) }

  // ── the computer ────────────────────────────────────────────────────────────────────────────────────────────────

  /** Whether Chief is to be quiet, as the person last said at any Pro. */
  quiet = false
  /** Harness starts, and knows nothing of what was. */
  start(): void {
    this.note('= Harness starts')
    this.desk = new ChiefDesk({
      lines: { isOpen: () => this.isThere, pro: () => {}, tell: (line) => {
        this.lines.push(line)
        this.note(`    Chief hears ${JSON.stringify(line).slice(0, 170)}`)
        if ('said' in line) this.taken.delete(line.said.id)
        if ('perhaps' in line) {
          const { id, text, silentMs } = line.perhaps, { desk } = this
          // As Chief does: read as they pause, again as their silence grows for as long as it is the half of something, and at some time it has what comes next.
          this.pausedIn = id
          const from = this.t - (silentMs ?? 450), reads = ([at, ...more]: number[]): void => this.later(Math.max(0, from + at! - this.t) + this.readMs, () => {
            const chance = this.reads(text)
            if (this.pausedIn !== id || chance === undefined) return
            desk.through(id, { chance })
            if (chance < 0.5 && more.length) reads(more)
          })
          reads([500, 1_500, 3_000, 5_000, 8_000, 12_000])
          this.later(this.readyMs, () => { if (this.pausedIn === id) desk.through(id, { ready: true }) })
        }
        this.hears(line)
        return true
      } },
      voice: async () => this.speaker, start: () => ({ stop: () => {} }), connected: () => {}, left: () => {}, wakeDisplay: () => {}, look: async () => {}, soon: () => {}, here: () => {},
      talking: () => {}, mayBegin: () => true, volumes: { of: () => 10, set: () => {} },
      // The record every computer of the person's shares: it outlives Harness.
      quiet: { isQuiet: () => this.quiet, held: (is) => { this.quiet = is; this.desk.quieted() }, told: () => { this.quiet = true; this.desk.quieted() } },
    })
    this.session = new CableSession(this.host(), new DialLog(this.folder), this.open)
    this.desk.list(this.rows)
    this.session.start()
    this.isUp = true
  }
  /** It ends, and another one is there after [away]; Chief needs [chief] more. */
  restart(away: number, chief = 0): void {
    this.note('= Harness ends')
    this.isUp = false
    this.desk.stop()
    void this.session.stop()
    this.taken.clear()
    for (const { done } of this.out.splice(0)) done()
    this.onData = this.onClosed = undefined
    this.later(away, () => {
      this.isThere = !chief
      this.start()
      if (chief) this.later(chief, () => { this.isThere = true; this.desk.came(); this.desk.list(this.rows) })
    })
  }
  /** Chief's process alone ends, for [ms]. */
  loses(ms: number): void {
    this.note('= Chief is gone')
    this.isThere = false
    this.desk.went()
    const { desk } = this
    this.later(ms, () => { this.note('= Chief is there again'); this.isThere = true; if (this.desk === desk) { desk.came(); desk.list(this.rows) } })
  }
  lock(is: boolean): void {
    this.note(is ? '= the computer locks' : '= the computer unlocks')
    this.isLocked = is
    void (is ? this.session.sleep() : this.session.wake())
  }
  say(id: number, text: string, more: { answers?: string; about?: string; to?: string; ends?: true; more?: true } = {}): boolean {
    const isTaken = this.desk.say({ id, text, ...more })
    if (isTaken) this.taken.add(id)
    this.note(`    Chief says ${id} ${JSON.stringify(more)}: ${isTaken ? 'taken' : 'refused'}`)
    return isTaken
  }
  private readonly speaker: VoiceAccess = { speak: (text, signal) => this.speaks(text, signal) }
  private async *speaks(text: string, signal: AbortSignal): AsyncGenerator<Buffer> {
    await new Promise((resolve) => setTimeout(resolve, this.int(180, 700)))
    for (let left = text.length * 55 * 32; left > 0 && !signal.aborted; left -= 9_600) {
      yield Buffer.alloc(Math.min(left, 9_600), 3)
      await new Promise((resolve) => setTimeout(resolve, this.is(0.04) ? 900 : this.int(20, 160)))
    }
  }
  /** Somebody in another app comes or goes. */
  has(...others: Array<{ id: string; app: string }>): void { this.others = others; void this.session.syncAgents() }
  /** The line over LIVE: Tim, and an app for each of the others; none where he is alone. */
  private line(): AppList {
    const of = new Map([['harness', 3]])
    for (const { app } of this.others) of.set(app, (of.get(app) ?? 0) + 1)
    return { shown: '', who: this.others.map(({ id }) => id).join(), apps: of.size < 2 ? [] : [...of].map(([id, count]) => ({ id, name: id === 'harness' ? 'Tim' : id, count, waiting: 0, working: 0 })) }
  }
  private host(): CableHost {
    const nothing = (): void => {}
    return {
      localMachine: () => ({ id: 'm1', name: 'Mac' }), listMachines: async () => ({ machines: [], source: 'backend' as const }), selectedMachine: () => 'm1', selectMachine: async () => ({ ok: true as const }),
      listSwarms: () => ({ selected: '', swarms: [], tiles: [] }), selectSwarm: nothing, listUnread: () => [], appName: () => 'harness', voiceLang: () => 'en', agentTotal: () => 3, activeSwarm: () => '',
      listAgents: async () => OURS,
      listAgentSnapshot: async () => ({ agents: OURS, tab: 't1', total: OURS.length, apps: this.line() }),
      playerLibrary: async () => [...OURS, ...this.others.map(({ id, app }) => ({ id, name: `agent ${id}`, engine: 'codex', app, caps: 'sv' }))].map((one) => ({ ...one, machineId: 'm1', status: 'idle' as const, lastActivityAt: null })),
      describe: () => undefined, stopTurn: nothing, scrolled: nothing, answer: nothing,
      focus: (agentId: string) => { this.focused.push(agentId) }, openAgent: nothing, updateAgent: nothing, listModels: async () => [], recentSummaries: async () => [], forkAgent: async () => ({ ok: false as const, error: 'no' }), route: nothing,
      routeInWindow: nothing, appFocus: nothing, voiceEnded: nothing, spoke: nothing, voiceRefusal: nothing, isKnownPro: () => true, glassState: () => this.isLocked ? 'sleep' : 'wake', chief: this.desk,
      onFault: (error: unknown) => { this.note(`  FAULT ${String(error)}`); throw error }, log: (line: string) => { this.note(`  log ${line.slice(0, 170)}`) },
      sendTurn: (agentId: string, text: string) => { this.note(`    agent ${agentId} gets "${text}"`); this.atAgents.push({ agentId, text }) },
      voiceStreamDial: () => ({ url: `ws://127.0.0.1:${(this.recognizers.address() as AddressInfo).port}`, token: async () => 'token' }),
      // The second recognizer, for what the first made nothing of: the whole recording, a moment later.
      transcribe: async (pcm: Buffer) => {
        await new Promise<void>((resolve) => this.works(this.int(300, 1_500), resolve))
        return { transcript: this.sentence(numbersIn(pcm)), fallback: true }
      },
    } as unknown as CableHost
  }
  private sentence(heard: ReturnType<typeof numbersIn>): string {
    const words = heard.filter(({ blocks, word }) => blocks >= 12 && word < this.words.length).map(({ word }) => this.words[word])
    return words.length ? `${words.join(' ')}.` : ''
  }
  /** The recognizer: words as they are said, about once a second, those before a third of a second of silence for good, and all of them once the recording is over. */
  private recognizes(socket: ServerSocket): void {
    let rest: Buffer = Buffer.alloc(0), end = 0, told = 0, isOver = false, closing = -1
    const heard: ReturnType<typeof numbersIn> = []
    const send = (frame: Record<string, unknown>): void => { if (socket.readyState === 1) socket.send(JSON.stringify(frame)) }
    const tells = (final: boolean, at = end, until = heard.length): void => {
      if (isOver || this.slowMs || socket.readyState !== 1) return
      const text = this.sentence(heard.slice(told, until)).replace(/\.$/, '')
      // As the backend: of a stretch with no word in it nothing is told.
      if (text) send({ type: 'partial', text, final, start: 0, end: at / 100 })
      if (final) told = until
    }
    const tick = (): void => {
      if (isOver || this.slowMs || socket.readyState !== 1) return
      tells(false)
      this.later(this.int(700, 1_200), tick)
    }
    this.later(this.int(60, 300), () => send({ type: 'ready' }))
    this.later(900, tick)
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) {
        rest = Buffer.concat([rest, data])
        numbersIn(rest, end, heard)
        const blocks = Math.floor(rest.length / BLOCK), words = heard.length
        end += blocks
        rest = rest.subarray(blocks * BLOCK)
        if (words <= told || words === closing || end - heard[words - 1]!.last <= 30) return
        const at = end
        closing = words
        this.later(this.int(150, 300), () => tells(true, at, words))
        return
      }
      if ((JSON.parse(data.toString()) as { type: string }).type !== 'finalize') return
      isOver = true
      this.works(this.slowMs ?? this.int(120, 600), () => send({ type: 'done', text: this.sentence(heard) }))
    })
  }

  // ── the wire ────────────────────────────────────────────────────────────────────────────────────────────────────

  private readonly open = async (onData: (chunk: Buffer) => void, onClosed: (why: string) => void): Promise<CablePort | null> => {
    if (!this.isPlugged) return null
    this.onData = onData
    this.onClosed = onClosed
    const world = this, decoder = new CableDecoder()
    let isOpen = true
    return {
      path: '/dev/real-cable',
      get isOpen() { return isOpen && world.isPlugged },
      write: (bytes) => new Promise((done) => {
        const sent = this.hurts(Buffer.from(bytes), 'the Pro')
        decoder.feed(bytes, (frame) => {
          this.tells('  computer', frame.type, frame.payload)
          if (frame.type === CableType.Json && this.damages(Buffer.from(frame.payload).toString('utf8'))) { this.note('! damaged on its way'); sent[sent.length - 1]! ^= 0x5a }
        })
        this.out.push({ bytes: sent, done })
      }),
      close: async (why = 'closed') => {
        if (!isOpen) return
        isOpen = false
        onClosed(why)
      },
    }
  }
  private tells(who: string, type: number, payload: Uint8Array): void {
    const text = type === CableType.Json ? Buffer.from(payload).toString('utf8') : ''
    if (text && !QUIET_FRAMES.test(text)) this.note(`${who} ${text.slice(0, 170)}`)
  }
  plug(is: boolean): void {
    this.note(is ? '= the cable goes in' : '= the cable comes out')
    this.isPlugged = is
    if (is) return
    for (const { done } of this.out.splice(0)) done()
    const closed = this.onClosed
    this.onData = this.onClosed = undefined
    closed?.('gone')
  }
  /** The Pro starts again, as after a fault: its port goes, and is there again half a second later. */
  reboot(): void {
    this.note('= the Pro starts again')
    if (this.isPlugged) this.plug(false)
    this.pro.stop()
    this.pro = new Firmware(++this.starts)
    this.zero = this.t
    this.finger = []
    this.screen = { ...this.screen, dark: false, mic: false, talk: false, light: 'rests', page: 'off', note: '', line: '', lit: '' }
    this.later(this.int(300, 900), () => this.plug(true))
  }
  private hurts(bytes: Buffer, way: string): Buffer {
    if (!this.kind.isLossy || !this.mayHurt || !this.is(0.004)) return bytes
    this.count('damaged')
    this.note(`! damaged on its way to ${way}: ${bytes[3] === CableType.Json ? bytes.subarray(6, 100).toString('latin1') : `${bytes.length} bytes of sound`}`)
    this.hurtAt = this.t
    const at = this.int(0, bytes.length - 1), copy = Buffer.from(bytes)
    if (this.is(0.5)) { copy[at]! ^= 0x5a; return copy }
    return Buffer.concat([copy.subarray(0, at), copy.subarray(at + this.int(1, 700))])
  }

  // ── the person ──────────────────────────────────────────────────────────────────────────────────────────────────

  private touch(down: number, x: number, y: number, ms: number): void { this.finger.push([down, x, y, this.t + ms]) }
  tap(x = 360, y = 354, ms = this.int(50, 160)): void { this.note(`> they tap at ${x}, ${y}`); this.touch(1, x, y, 0); this.touch(0, x, y, ms) }
  hold(ms = 1_400): void { this.note('> they hold the light'); this.touch(1, 360, 354, 0); this.touch(1, 363, 355, 600); this.touch(0, 362, 353, ms) }
  swipe(isLeft: boolean): void {
    this.note(`> they swipe ${isLeft ? 'left' : 'right'}`)
    const [from, to] = isLeft ? [610, 110] : [110, 610]
    this.touch(1, from, 330, 0); this.touch(1, 360, 330, 80); this.touch(0, to, 330, 160)
  }
  /** Up over the glass from where they are, in a fifth of a second. */
  stroke(x: number, y: number): void {
    this.note(`> they stroke up from ${x}, ${y}`)
    this.touch(1, x, y, 0); this.touch(1, x, Math.max(0, y - 90), 80); this.touch(0, x, Math.max(0, y - 220), 180)
  }
  /** What can be touched, by what it does. */
  of(action: string): Array<{ x: number; y: number; id: string }> {
    return this.screen.hits.filter((hit) => hit.action === action).map(({ x, y, w, h, id }) => ({ x: x + (w >> 1), y: y + (h >> 1), id }))
  }
  get isLight(): boolean { return ['off', 'chief', 'listen', 'waiting'].includes(this.screen.page) }
  /** They say [count] words, with a [breath] here and there. How long that takes. */
  speak(count: number, breath = 0): { ms: number; text: string } {
    let at = Math.ceil(this.t / STEP_MS) * STEP_MS + STEP_MS
    const first = this.words.length
    for (let i = 0; i < count; i++) {
      this.voice.push({ from: at, to: at + 260, word: this.words.length, level: this.level })
      this.words.push(`w${this.words.length}`)
      this.into.push(undefined)
      at += 260 + (this.is(breath) ? this.int(150, 420) : 60)
    }
    const text = this.words.slice(first).join(' ')
    this.note(`> they say ${text}, at ${this.level}`)
    return { ms: at - this.t, text }
  }
  /** A voice with no word in it, theirs as they think or somebody else's beside them, once that is quiet again. */
  hum(ms: number, level = this.level): number {
    this.note(`> somebody hums for ${ms} ms, at ${level}`)
    this.voice.push({ from: this.t, to: this.t + ms, word: 0, level })
    return ms
  }
  get isSpeaking(): boolean { return this.voice.some(({ to }) => to > this.t) }
  private sound(): Buffer {
    const block = Buffer.alloc(BLOCK), now = this.voice.find(({ from, to }) => from <= this.t && this.t < to)
    if (now) {
      const whose = this.screen.mic ? this.screen.line || 'Chief' : 'nobody', was = this.into[now.word]
      this.into[now.word] = was === undefined || was === whose ? whose : 'more than one'
    }
    for (let i = 0; i < BLOCK / 2; i++) {
      let v = (now ? (i % 40 < 20 ? -now.level : now.level) : i * 7 % 5 * 8 - 16) + (this.office?.[(this.t * 16 + i) % this.office.length] ?? 0)
      if (i < 16) v = (v & ~1) | ((now?.word ?? 0) >> i & 1)
      block.writeInt16LE(v, i * 2)
    }
    this.voice = this.voice.filter(({ to }) => to > this.t)
    return block
  }

  // ── both ────────────────────────────────────────────────────────────────────────────────────────────────────────

  async run(ms: number): Promise<void> { for (const end = this.t + ms; this.t < end;) await this.step() }

  private async step(): Promise<void> {
    const { talk, mic, light } = this.screen
    // Five steps in one where nothing goes on.
    const isIdle = !talk && !mic && light === 'rests' && !this.out.length && !this.finger.length && !this.isSpeaking && !this.todo.some(({ at }) => at <= this.t + 5 * STEP_MS)
    const ms = isIdle ? 5 * STEP_MS : STEP_MS
    this.t += ms
    const due = this.todo.filter(({ at }) => at <= this.t).sort((a, b) => a.at - b.at || a.n - b.n)
    this.todo = this.todo.filter(({ at }) => at > this.t)
    for (const { go } of due) go()
    const command: Record<string, unknown> = { at: this.t - this.zero, host: this.isPlugged, ...(!isIdle && { pcm: this.sound().toString('base64') }), ...(this.button && { button: this.button }) }
    this.button = undefined
    const points = this.finger.filter(([, , , at]) => at <= this.t)
    this.finger = this.finger.filter(([, , , at]) => at > this.t)
    if (points.length) command.touch = points.map(([down, x, y, at]) => [down, x, y, at - this.zero])
    // 600 KB in a second, as the board's port takes them.
    const sent: Array<() => void> = [], bytes: Buffer[] = []
    for (let room = 6_000; this.out.length && room > 0;) {
      const next = this.out[0]!
      bytes.push(next.bytes.subarray(0, room))
      if (next.bytes.length > room) { next.bytes = next.bytes.subarray(room); break }
      room -= next.bytes.length
      sent.push(next.done)
      this.out.shift()
    }
    if (bytes.length) command.rx = Buffer.concat(bytes).toString('base64')
    const { pro } = this, answer = await pro.cmd(command)
    if (answer.fault) throw new Broken(`the firmware: ${JSON.stringify(answer.fault)}`)
    for (const done of sent) done()
    // A dark glass draws nothing, so what is on it is asked for.
    if (answer.screen) this.sees(answer.screen)
    else if (this.t % 200 < ms) this.sees(await pro.cmd({ screen: true }) as unknown as Screen)
    for (const frame of answer.tx) {
      const raw = Buffer.from(frame, 'base64')
      new CableDecoder().feed(raw, ({ type, payload }) => this.tells('      Pro', type, payload))
      this.onData?.(this.hurts(raw, 'the computer'))
    }
    await settle()
    await vi.advanceTimersByTimeAsync(ms)
    await settle()
    this.agree()
  }
  private sees(now: Screen): void {
    const was = this.screen, tell = (s: Screen): string => [s.page, s.light, s.mic && 'mic', s.talk && 'talk', s.line, s.dark && 'dark'].filter(Boolean).join(' ')
    this.screen = now
    if (tell(was) !== tell(now)) this.note(`      Pro shows ${tell(now)}`)
  }

  private readonly since = new Map<string, number>()
  /** What the two hold differently, for how long at most, and since when. */
  readonly apart = new Map<string, [ms: number, at: number]>()
  /** The computer's side of a talk, as its session has it. */
  get computer(): { talks: boolean; thinks: boolean; clip?: { own?: { isAside?: true } } } | undefined { return (this.session as unknown as { chief?: World['computer'] } | undefined)?.chief }
  /** Both ends hold the same talk, the same microphone and the same light. A thing may take a moment to cross; more than its limit is a fault. */
  private agree(): void {
    const { computer } = this, { talk, mic, light, dark, note } = this.screen
    const isOpen = !!(this.session as unknown as { voice?: object | null } | undefined)?.voice
    const holds = (what: string, is: boolean, most: number): void => {
      if (!is || !this.isUp || !this.isThere || !this.isPlugged || !computer || dark || this.isLocked) { this.since.delete(what); return }
      const from = this.since.get(what) ?? this.t, ms = this.t - from
      this.since.set(what, from)
      if (ms > (this.apart.get(what)?.[0] ?? 0)) this.apart.set(what, [ms, from])
      // What was damaged may have been the one word of it: then the longer limits of both ends hold.
      if (ms > (this.t - this.hurtAt < 100_000 ? 95_000 : most)) throw new Broken(`${what} for ${ms} ms, since ${(from / 1000).toFixed(2)}`)
    }
    // The one sentence that a hold gets is no talk to the computer.
    holds('a talk on the Pro alone', talk && !note && !computer?.talks && !computer?.clip?.own?.isAside, 2_000)
    holds('a talk on the computer alone', !talk && computer?.talks === true, 2_000)
    holds('a microphone open on the Pro alone', mic && !isOpen, 1_500)
    holds('a microphone open on the computer alone', !mic && isOpen, 1_500)
    holds('a light that thinks of nothing', light === 'thinks' && !computer?.thinks && !computer?.clip && !isOpen && !this.busy, 4_000)
    holds('a clip that the Pro knows nothing of', computer?.clip !== undefined && !talk, 6_000)
  }
}
