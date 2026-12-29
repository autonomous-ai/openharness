/**
 * Chief at the computer's end of a Harness Pro (devices/harness-pro/docs/chief.md, "On the cable"): its frames each way,
 * and the clip Chief speaks, byte by byte. One ChiefPro a Pro that said `chief: v3`, made by its session
 * (cableSession.ts); one ChiefDesk for them all, between them and Chief's process (services/devicesListener.ts). Every
 * other board, and a Pro that does not say it, never reaches this file.
 *
 * What Chief says is the person's and their agents' business: no line here holds a word of it, only lengths and times.
 */
import { randomUUID } from 'node:crypto'
import type { ChiefClip, ChiefLine, VoiceAccess } from '../chief/types.js'
import { errorKind } from '../lib/log.js'
import { speech } from './chiefSpeech.js'
import { percentOf } from './chiefVolume.js'

/** Whom a Pro names when the person talks to Chief: no agent has this id. */
export const CHIEF = '@chief'

/** The most sound in one frame, beside its header of three numbers. */
const PART_BYTES = 4_096
/** A frame is acknowledged in a few milliseconds. One that is not within this is sent once more. */
const ACK_MS = 1_000
/** How long a clip may stand still: a lost frame sent again, or a clip before it still leaving the speaker. */
const STILL_MS = 2 * ACK_MS
/** A Pro that holds no more than before is asked again this much later: its speaker still has the clip before. */
const AGAIN_MS = 100
/** Past a clip's own length, how long until its end is told: a chime goes first, and its last sound leaves the speaker. */
const PLAYED_MS = 5_000
/** How long the light thinks at most, as the Pro has it (`CHIEF_THINK_MS`). */
const THINK_MS = 60_000
/** How long a microphone that Chief's words opened waits for a first sound, as the Pro has it (`CHIEF_LISTEN_MS`). */
const LISTEN_MS = 20_000
/** A voice that has not said it all by now is given up: it takes a second or two. */
const VOICE_MS = 20_000
/** A Pro set quiet says so after each `chief.ready`, at once. One that has not by then is not: it started again. */
const QUIET_SAID_MS = 2_000
/** The most small lights and waiting decisions a Pro draws. */
const WAITING_MAX = 49
/** As services/devicesListener.ts CHIEF_KEYS_MAX: a Pro refuses a longer list whole. */
const KEYS_MAX = 100
/** Touches a second: a hand makes a few. */
const TOUCHES_PER_SECOND = 10

type Frame = { t: string; [key: string]: unknown }

/** What its session gives Chief of a Pro's cable. */
export interface ChiefPort {
  /** The Pro's own address, from its hello. */
  mac: string
  /** One frame, as the session sends any: false when it did not go. */
  send(frame: Frame): Promise<boolean>
  /** One frame of sound. Rejects when it did not go. */
  sound(packet: Buffer): Promise<void>
  /** The person's microphone is open, for Chief or for an agent. */
  talking(): boolean
  /** This computer is locked, so the glass is dark. */
  asleep: boolean
  log(line: string): void
}

export interface ChiefDeskDeps {
  /** The line to Chief's process (services/devicesListener.ts `chiefStream`): open for as long as it is there. */
  lines: { isOpen(): boolean; pro(state: { pro: boolean; quiet: boolean }): void; tell(line: ChiefLine): boolean }
  /** How loud Chief speaks on each Pro (chiefVolume.ts), by its mac. */
  volumes: { of(mac: string): number; set(mac: string, level: number): void }
  /** Chief's voice, null when this computer has none: it has said why. */
  voice(): Promise<VoiceAccess | null>
  /** The person begins to talk to Chief, or asks what waits: words for an agent may follow in some seconds. */
  soon(): void
  /** Starts Chief's process: once, with the first Pro, and again after `without`. */
  start(): { stop(): void }
  /** A Pro with Chief said hello. */
  connected(): void
  /** Lights this computer's display. It stays locked. */
  wakeDisplay(): void
}

/** Every Pro with Chief on this computer, and what Chief last showed on them. */
export class ChiefDesk {
  private readonly pros = new Set<ChiefPro>()
  private process: { stop(): void } | undefined
  /** How many hold Chief's process down (`without`). */
  private down = 0
  private stopped = false
  waiting = 0
  order: readonly string[] = []

  constructor(private readonly deps: ChiefDeskDeps) {}

  /** A Pro said hello. */
  connect(port: ChiefPort): ChiefPro {
    const pro = new ChiefPro(this, port)
    this.pros.add(pro)
    this.run()
    this.changed()
    this.deps.connected()
    return pro
  }

  private run(): void {
    if (!this.down && !this.stopped) this.process ??= this.deps.start()
  }

  /** Runs [body] with Chief's process stopped, and starts it again where it ran, or a Pro came meanwhile: what it keeps is
   *  being deleted (chief/shared/share.ts). */
  async without<T>(body: () => Promise<T>): Promise<T> {
    const ran = this.process !== undefined
    this.process?.stop()
    this.process = undefined
    this.down++
    try { return await body() } finally {
      this.down--
      if (ran || this.pros.size) this.run()
    }
  }

  left(pro: ChiefPro): void {
    if (this.pros.delete(pro)) this.changed()
  }

  stop(): void {
    this.stopped = true
    for (const pro of [...this.pros]) pro.close()
    this.process?.stop()
    this.process = undefined
  }

  // ── from Chief ────────────────────────────────────────────────────────────────────────────────────────────────

  light(waiting: number): void {
    this.waiting = Math.min(waiting, WAITING_MAX)
    if (this.there) for (const pro of this.pros) void pro.light()
  }

  keys(ids: readonly string[]): void {
    this.order = ids.slice(0, KEYS_MAX)
    if (this.there) for (const pro of this.pros) void pro.keys()
  }

  /** The person's words went to an agent from a Pro: it is first at once, before Chief has read them there. */
  talked(agentId: string): void {
    if (this.order[0] !== agentId) this.keys([agentId, ...this.order.filter((id) => id !== agentId)])
  }

  /** Whether a Pro took the clip: the one it answers, the one just touched, else any Chief may speak on. */
  say(clip: ChiefClip): boolean {
    return [...this.pros].sort((a, b) => Number(b.thinks) - Number(a.thinks)).some((pro) => pro.say(clip))
  }

  /** How loud Chief speaks on the Pro the person spoke to, or on each when they spoke to none. [level]: from the next clip
   *  on, and kept. None with no Pro. */
  volume(level?: number): number | undefined {
    const asked = [...this.pros].filter((pro) => pro.thinks), to = asked.length > 0 ? asked : [...this.pros]
    if (level !== undefined) for (const pro of to) pro.setVolume(level)
    return to[0]?.volume
  }

  /** Nothing to say to what was just said or touched. [missed]: it was a sound and no words. */
  end(missed = false): void {
    for (const pro of this.pros) pro.end(missed)
  }

  /** An agent took the person's words. */
  sent(): void {
    for (const pro of this.pros) pro.sent()
  }

  /** Chief's process is there, for the first time or again: the light may be touched. */
  came(): void {
    for (const pro of this.pros) void pro.ready()
  }

  /** It went: nobody answers, so the light is dim until it is back. */
  went(): void {
    for (const pro of this.pros) pro.gone()
  }

  get there(): boolean { return this.deps.lines.isOpen() }

  // ── from the Pros ─────────────────────────────────────────────────────────────────────────────────────────────

  tell(line: ChiefLine): boolean {
    return this.deps.lines.tell(line)
  }

  changed(): void {
    const awake = [...this.pros].filter((pro) => !pro.asleep)
    this.deps.lines.pro({ pro: awake.length > 0, quiet: awake.length > 0 && awake.every((pro) => pro.quiet) })
  }

  get volumes(): ChiefDeskDeps['volumes'] { return this.deps.volumes }

  voice(): Promise<VoiceAccess | null> {
    return this.deps.voice()
  }

  soon(): void {
    this.deps.soon()
  }

  wakeDisplay(): void {
    this.deps.wakeDisplay()
  }
}

/** A clip from the moment it is taken until one `said` line tells what came of it. */
interface Clip {
  id: number
  stop: AbortController
  /** The Pro's word on its bytes, and on its end. */
  acked(held: number): void
  played(ok: boolean): void
}

export class ChiefPro {
  asleep: boolean
  quiet = false
  /** What the light thinks about: a note, by its id, or a touch (none). */
  private thinking: { note?: string; timer: NodeJS.Timeout } | undefined
  private clip: Clip | undefined
  /** Chief was told that the person speaks to it. */
  private speaking = false
  /** Until when an open microphone may be the one Chief's own words opened. */
  private listens = 0
  private quietSaid: NodeJS.Timeout | undefined
  private readonly touches: number[] = []

  constructor(private readonly desk: ChiefDesk, private readonly port: ChiefPort) {
    this.asleep = port.asleep
  }

  get thinks(): boolean { return this.thinking !== undefined }

  // ── what the Pro shows ────────────────────────────────────────────────────────────────────────────────────────

  /** After each welcome, and as Chief's process comes: a Pro whose session started again knows nothing, and says it is
   *  quiet only if it is. Never while Chief is not there: its light would take a touch that nobody answers. */
  async ready(): Promise<void> {
    if (!this.desk.there) return
    clearTimeout(this.quietSaid)
    this.quietSaid = setTimeout(() => this.setQuiet(false), QUIET_SAID_MS).unref()
    // First, so that nothing is said before it.
    await this.tellVolume()
    await this.port.send({ t: 'chief.ready' })
    await this.light()
    await this.keys()
  }

  /** Chief's process went: what it was saying or was asked is over. */
  gone(): void {
    this.cut()
    this.settle()
    void this.port.send({ t: 'chief.gone' })
  }

  get volume(): number { return this.desk.volumes.of(this.port.mac) }

  setVolume(level: number): void {
    this.desk.volumes.set(this.port.mac, level)
    void this.tellVolume()
  }

  /** Before each `chief.ready`, as a Pro forgets it when it starts again, and never before a clip: one that turned itself down
   *  as its supply fell stays so until it is told again. */
  private tellVolume(): Promise<boolean> {
    return this.port.send({ t: 'chief.control', op: 'volume', volume: percentOf(this.volume) })
  }

  light(): Promise<boolean> {
    return this.port.send({ t: 'chief.light', waiting: this.desk.waiting })
  }

  keys(): Promise<boolean> {
    return this.port.send({ t: 'chief.keys', ids: this.desk.order })
  }

  sent(): void {
    void this.port.send({ t: 'chief.sent' })
  }

  // ── what the person does ──────────────────────────────────────────────────────────────────────────────────────

  /** This computer was locked, or unlocked. Locked, the Pro forgets what it thought about and said. */
  sleep(asleep: boolean): void {
    if (this.asleep === asleep) return
    this.asleep = asleep
    if (asleep) {
      this.cut()
      this.settle()
    }
    this.desk.changed()
  }

  /** Its port closed, or it is no Pro with Chief any more. */
  close(): void {
    this.speaks(false)
    this.cut()
    this.settle()
    clearTimeout(this.quietSaid)
    this.desk.left(this)
  }

  /** The microphone opened for Chief: what would slow its answer gives way from here on. */
  begun(): void {
    this.desk.soon()
    this.speaks(true)
  }

  /** What it recorded was taken back, or lost. */
  dropped(): void {
    this.speaks(false)
  }

  private speaks(is: boolean): void {
    if (this.speaking === is) return
    this.speaking = is
    this.desk.tell({ speaking: is })
  }

  /** What a note to Chief says, [ms] after its end, '' when nothing was made out of it. Whatever was being said is over: they talked. */
  heard(text: string, ms?: number): void {
    this.cut()
    // Words end it by themselves.
    if (text) this.speaking = false
    else this.speaks(false)
    this.listens = 0
    const note = randomUUID()
    const told = this.desk.tell({ heard: { id: note, text, ...(ms !== undefined && { ms: Math.round(ms) }) } })
    this.think(note)
    if (!text || !told) this.end(!text)
  }

  /** A `chief.*` frame of the Pro's. Anything not as chief.md has it does nothing. */
  frame(msg: Frame): void {
    const { t, id } = msg
    if (t === 'chief.ack') {
      if (this.clip?.id === id && typeof msg.offset === 'number') this.clip!.acked(msg.offset)
    } else if (t === 'chief.played') {
      if (this.clip?.id === id) this.clip!.played(msg.ok === true)
    } else if (t === 'chief.control' && this.paced()) this.touched(msg)
  }

  private touched({ op, id, agentId }: Frame): void {
    switch (op) {
      case 'next': {
        this.desk.soon()
        this.cut()
        this.think()
        const light = typeof id === 'number' && Number.isInteger(id) && id >= 0 && id <= 5 ? id : 0
        const agent = typeof agentId === 'string' && agentId && agentId.length <= 128 ? { agent: agentId } : {}
        if (!this.desk.tell({ touch: 'next', light, ...agent })) this.end()
        return
      }
      case 'later':
      case 'stop':
        this.cut()
        this.settle()
        this.listens = 0
        this.desk.tell({ touch: op })
        return
      case 'quiet':
      case 'voice':
        clearTimeout(this.quietSaid)
        this.setQuiet(op === 'quiet')
        return
      case 'wakeDisplay':
        // A touch on a dark glass. Nothing else lights a locked computer's display.
        if (this.asleep) this.desk.wakeDisplay()
    }
  }

  private paced(): boolean {
    const now = performance.now()
    if (this.touches.length === TOUCHES_PER_SECOND && now - this.touches[0]! < 1_000) return false
    this.touches.push(now)
    if (this.touches.length > TOUCHES_PER_SECOND) this.touches.shift()
    return true
  }

  private setQuiet(quiet: boolean): void {
    if (this.quiet === quiet) return
    this.quiet = quiet
    this.desk.changed()
  }

  // ── thinking ──────────────────────────────────────────────────────────────────────────────────────────────────

  private think(note?: string): void {
    this.settle()
    this.thinking = { note, timer: setTimeout(() => {
      this.port.log('chief: no answer in a minute')
      this.end()
    }, THINK_MS).unref() }
  }

  /** The light thinks no more, and the Pro knows it already. */
  private settle(): void {
    clearTimeout(this.thinking?.timer)
    this.thinking = undefined
  }

  /** Nothing to say. [missed]: nothing was made out of what was said, so a microphone Chief had opened opens again. */
  end(missed = false): void {
    if (!this.thinking) return
    this.settle()
    void this.port.send({ t: 'chief.end', ...(missed && { missed }) })
  }

  // ── the clip ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** Takes a clip the Pro would take now. What came of it is told on Chief's line, once. */
  say(clip: ChiefClip): boolean {
    if (!this.takes(clip)) return false
    const mine: Clip = { id: clip.id, stop: new AbortController(), acked: () => {}, played: () => {} }
    this.clip = mine
    void this.speak(mine, clip).then((ok) => {
      if (this.clip === mine) {
        this.clip = undefined
        // An answer that was not heard leaves the light thinking, or holding half a clip: both end with this.
        if (!ok) this.end()
      }
      this.desk.tell({ said: { id: clip.id, ok } })
      // Left unhandled, a throw here would end the whole devices process.
    }).catch((error: unknown) => this.port.log(`chief: clip · ${errorKind(error)}`))
    return true
  }

  private takes({ answers }: ChiefClip): boolean {
    if (this.asleep || this.clip) return false
    if (answers !== undefined) return this.thinking?.note === answers
    // Words of its own while the person waits for an answer to theirs would come out of nowhere: only a touch asks for any.
    if (this.thinking) return this.thinking.note === undefined
    // Chief may add to what it asked before the person has begun: the Pro knows whether they have, and refuses it then.
    return !this.quiet && (performance.now() < this.listens || !this.port.talking())
  }

  /** Nobody is to hear the clip any more. */
  private cut(): void {
    this.clip?.stop.abort()
    this.clip = undefined
  }

  /** Never rejects. */
  private async speak(clip: Clip, { text, listen }: ChiefClip): Promise<boolean> {
    const { signal } = clip.stop
    const answer = this.thinking !== undefined
    const asked = performance.now()
    try {
      const voice = await this.desk.voice()
      if (!voice || signal.aborted) return false
      const said = await speech(voice, text, AbortSignal.any([signal, AbortSignal.timeout(VOICE_MS)]))
      if (!said) {
        this.port.log('chief: not said · its first sentence is longer than a clip')
        return false
      }
      const made = performance.now()
      const played = await this.play(clip, said.pcm, { answer, listen }, () => {
        this.desk.tell({ speaks: { id: clip.id, voice: Math.round(made - asked), began: Math.round(performance.now() - asked) } })
      })
      this.port.log(`chief: clip ${(said.pcm.length / 32_000).toFixed(1)}s${said.whole ? '' : ' · its last sentences left out'} · voice ${Math.round(made - asked)}ms · ${played}`)
      if (played !== 'played') return false
      this.listens = listen ? performance.now() + LISTEN_MS : 0
      return true
    } catch (error) {
      if (!signal.aborted) this.port.log(`chief: not said · ${errorKind(error)}`)
      return false
    }
  }

  /** The clip to the Pro, a frame at a time, and what became of it, in the log's words. */
  private async play(clip: Clip, pcm: Buffer, how: { answer: boolean; listen: boolean }, began: () => void): Promise<string> {
    const { id, stop: { signal } } = clip
    let held = 0
    let over: string | undefined
    let wake = (): void => {}
    let soon = (): void => {}
    /** Until the Pro says something new, or [ms]. */
    const word = (ms: number): Promise<void> => new Promise((resolve) => {
      let timer = setTimeout(resolve, ms)
      wake = () => {
        clearTimeout(timer)
        resolve()
      }
      soon = () => {
        clearTimeout(timer)
        timer = setTimeout(resolve, AGAIN_MS)
      }
    })
    const end = (what: string): void => {
      over ??= what
      wake()
    }
    clip.acked = (at) => {
      if (at === -1) end('refused')
      // No more than before: its speaker still has the last clip, or this is the late word on a frame sent twice. Waited
      // on a moment more, so the second does not have the next frame sent twice too.
      else if (at === held && held < pcm.length) soon()
      // Where to go on, also when that is less than was sent.
      else if (at > held && at <= pcm.length) {
        if (!held) began()
        held = at
        wake()
      }
    }
    clip.played = (ok) => end(ok ? 'played' : 'not played')
    signal.addEventListener('abort', () => end('cut'), { once: true })
    if (signal.aborted) return 'cut'

    if (!await this.port.send({ t: 'chief.say', id, ...how })) return 'not sent'
    let moved = performance.now()
    while (held < pcm.length && !over) {
      const from = held
      // Listening before it is written: the word on it can come before the write's own end.
      const next = word(ACK_MS)
      await this.port.sound(frameOf(id, from, pcm))
      await next
      if (held > from) moved = performance.now()
      else if (!over && performance.now() - moved >= STILL_MS) return 'not taken'
    }
    // The Pro has all of it, and speaks: it thinks no more. A short clip can be over before its last frame's word is read.
    if (held === pcm.length) this.settle()
    if (!over) await word(pcm.length / 32 + PLAYED_MS)
    return over ?? 'not heard of again'
  }
}

/** `u32 id, u32 offset, u32 total`, then the sound from [offset]. */
function frameOf(id: number, offset: number, pcm: Buffer): Buffer {
  const head = Buffer.alloc(12)
  head.writeUInt32LE(id, 0)
  head.writeUInt32LE(offset, 4)
  head.writeUInt32LE(pcm.length, 8)
  return Buffer.concat([head, pcm.subarray(offset, offset + PART_BYTES)])
}
