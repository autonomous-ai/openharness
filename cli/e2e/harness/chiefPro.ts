/**
 * A Harness Pro that has Chief, on a pseudo-terminal: the firmware's side of devices/harness-pro/docs/chief.md. It
 * keeps the light as the glass would show it, takes a clip byte by byte as the board does (each frame acknowledged with
 * what it now holds, one out of place refused), begins to speak it with a quarter of a second in hand, whether or not its end
 * is known by then, plays it, and says so. What it heard is words, not sound: the fake voice
 * (harness/chiefRelay.ts) writes the text it was asked to speak into the sound, so a test reads what reached the
 * speaker, never what a log says was sent.
 *
 * From v5 on it holds one talk, as the firmware does: a touch or Chief begins it, the microphone is open after every clip and
 * sends the room, and twenty seconds in which nobody speaks end it. DECISIONS is there row by row, still under a finger.
 *
 * On LIVE each tile is a line to its agent (`lines`, devices/harness-pro/docs/live-talk.md): a talk with the agent's id on it, back and forth, that nobody saying a word for
 * twenty seconds ends. Each turn of theirs is a recording of its own, and the next begins as that ends: the light never thinks there. A tile with news is green, and what an agent
 * says is taken on its own open line alone.
 *
 * It takes a firmware update too (`fw`), as the board does: none while a voice is open, each slice in its place, the whole image by
 * its sha256, and its own version inside it held to the offer's (firmware/main/sys/fw_update.c), then it starts again on the new
 * one. Until then it shows that and nothing else: it says nothing, and no touch does anything.
 */
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { heardClip } from '../../src/cable/__fixtures__/heardClip.js'
import { raised } from '../../src/cable/voiceGain.js'
import { lettersOf } from '../../src/cable/voiceLevel.js'
import { CableType } from '../../src/cable/cableFrame.js'
import { until } from './daemon.js'
import { SETTINGS } from './desk.js'
import { FakeDial, type DialMessage } from './fakeDial.js'
import { wordsIn } from './chiefRelay.js'

/** What a Pro with Chief greets with (devices/harness-pro/docs/cable.md section 1), and Chief's own key. */
const PRO = {
  board: 'pro', swarms: 'members-v1', recap: 'long-v1', activity: 'steps-v1', stats: 'turn-v1', player: 'library-v1', appFilter: 'v1',
  questionTier: 'v1', appCards: 'v1', needs: 'v1', clock: 'v1', wake: 'v1', glass: 'v1', chief: 'v5', lines: 'v3',
}
/** Whether this Pro holds one talk (v5): the stories of it wait for a daemon that does too. */
export const HAS_TALKS = !['v3', 'v4'].includes(PRO.chief)
/** The longest clip the board has room for: 16 s of 16 kHz mono PCM16. */
const MAX_CLIP = 16 * 32_000
/** Sound in hand from which the speaker begins, a quarter of a second, and how long it stands still for more before the clip is over. */
const BEGINS = 8_000
const DRY_MS = 25_000
/** A pause this long ends what the person says to Chief, and one of the first length is told, as it may (firmware/main/app/pro_app.c
 *  CHIEF_PAUSE_MS, CHIEF_HUSH_MS). */
const PAUSE_MS = 1_050
/** Told to go on listening, in a pause, it does for so long (CHIEF_PAUSE_MS less the half second that such a word is late). */
const HELD_MS = 550
/** `CHIEF_PAUSE=250`: whatever they say has a pause at its end, as with a real Pro, which tells of it half a second after their last word and ends
 *  the note half a second later: here so many ms, with the sound of the whole pause in it. Else the note ends with their last word. */
const PAUSED_MS = Number(process.env.CHIEF_PAUSE ?? 0)
const HUSH_MS = 450
/** A green tile that was pressed is at rest again after so long with nothing said; and two taps on one so soon after each other are one. */
const NEWS_MS = 10_000, TILE_TWICE_MS = 350
/** A line that ended by itself so soon before the finger came down: they meant to hang up, and it opens none. */
const HUNG_UP_MS = 400
/** What was on its way as a line began, or ended, comes so long after that. */
const LINE_LATE_MS = 1_500
/** The most green tiles there are. */
const MOST_NEWS = 100
/** A talk in which nobody speaks for so long is over; and a light was tapped so long ago with no word since, that Chief may begin. */
const TALK_MS = 20_000
const LEAD_MS = 2_500
/** A light that thinks for so long is answered by nobody; and a tap so soon after a pause ended their words means only that pause. */
const THINK_MS = 60_000
const LATE_TAP_MS = 1_000
/** What it draws beside Chief, none of which comes in a talk; and so long after one began, what comes was on its way. */
const LISTS = new Set(['machines.begin', 'machine', 'machines.end', 'machine.updated', 'swarms', 'agents.begin', 'agent', 'agents.end', 'apps', 'notif.replace', 'needs', 'clock'])
const ON_ITS_WAY_MS = 2_000
/** A tap while Chief is away is a wish to know: for so long after it one sentence may come. */
const WISH_MS = 10_000
/** A tap from before the first Chief after a plug-in waits for so long, and the talk begins with him (from firmware 0.1.6424). Where he says
 *  why he is not there, that was the answer. */
const EARLY_MS = 10_000
/** The most rows of DECISIONS a frame has, the most there are, and what a row holds, in bytes. */
const ROWS = { pick: 40, page: 12, most: 49, id: 24, words: 48 }

/** What they say, as the fake backend's speech to text has it: a part for each time they begin, with ` … ` between them. A voice takes its time for that, and more words than it can
 *  have said are nobody's. */
export interface Mouth { readonly speech: string | null; textNumber(): number }
export interface Heard {
  id: number
  text: string
  /** The agent that said it, on its line of LIVE. Chief's own have none. */
  to?: string
  answer: boolean
  listen: boolean
  /** 32,000 a second. */
  bytes: number
  /** When the speaker began with it (ms since the epoch). */
  began: number
  /** How long it stood still on the way, as what comes next was not there yet. */
  still: number
}
/** A row of DECISIONS. */
export interface Row { id: string; topic: string; agent: string; /** When it opened, in seconds since 1970. */ since?: number; urgent?: boolean; /** What Chief would choose, in the option's own words. */ pick?: string }
/** How Chief goes about what waits, as it stands over DECISIONS; a tap goes to the next (devices/harness-pro/docs/decision-model.md). */
export const MODES = ['advice', 'auto', 'ask'] as const
export type Mode = (typeof MODES)[number]
/** Two taps on it so soon after each other are one, and for so long after a tap no list that was on its way takes it back. */
const MODE_TWICE_MS = 350, MODE_STANDS_MS = 3_000
export type Over = 'silence' | 'tap' | 'end'
/** Every Pro that a story has. `real` is the firmware's own, built for this computer (devices/harness-pro/firmware/test/pro_sim.c). */
export const MACS = { first: 'e2:e0:00:00:00:0c', another: 'e2:e0:00:00:00:0d', updated: 'e2:e0:00:00:00:0e', real: '02:00:00:00:00:01' }
/** A talk, from its first moment: who began it, and what ended it, when. [to]: it is the line of that agent. */
export interface Talk { by: 'tap' | 'row' | 'chief' | 'agent'; to?: string; at: number; over?: Over | 'lost' | 'elsewhere'; overAt?: number }

interface Clip {
  id: number
  /** The decision it is about. */
  about?: string
  to?: string
  /** 0 until its length is known, with its last frame at the latest. */
  total: number
  parts: Buffer[]
  held: number
  answer: boolean
  listen: boolean
  landed: boolean
  began: number
  /** When the sound in hand is said, and what ends the clip a while after that. */
  lasts: number
  still: number
  dry?: NodeJS.Timeout
}

export class ChiefPro {
  /** Every clip that played to its end, in order. */
  readonly heard: Heard[] = []
  /** Clips it refused, and why. */
  readonly refused: Array<{ id: number; why: string }> = []
  /** What broke the contract: a frame no firmware would take. A test ends by finding this empty. */
  readonly broken: string[] = []
  /** A clip that has landed is still being spoken, until `finish` or `cut`. */
  hold = false
  /** Why the light thinks: a voice note went out, or a touch asked to be told. It stops at a clip or `chief.end`. */
  thinking: 'voice' | 'touch' | null = null
  /** Every talk there was, oldest first, and when the microphone opened in them. */
  readonly talks: Talk[] = []
  readonly opened: number[] = []
  /** DECISIONS as it is drawn, the row that is talked about, and those that turned green, in order. */
  /** DECISIONS as they see it: in Ask nobody is told what Chief would choose. */
  get rows(): Row[] { return this.mode === 'ask' ? this.held.map(({ pick: _, ...row }) => row) : this.held }
  private held: Row[] = []
  /** The word at the top right of DECISIONS, none while no list has named one; and the one the last list said (firmware pod/decisions.c). */
  mode: Mode | null = null
  private toldMode: Mode | null = null
  private tappedMode = 0
  private standing?: NodeJS.Timeout
  lit: string | null = null
  /** The agents whose tiles are green, those whose tile chimed as it turned green, and who had their words: "Sent" on its tile. */
  news: string[] = []
  readonly chimes: string[] = []
  readonly sentTo: Array<{ to: string; at: number }> = []
  private isNews?: NodeJS.Timeout
  /** The computer has it listen on until then. */
  private heldUntilThen = 0
  readonly decided: string[] = []
  /** The screen it shows. A talk brings the light, and once it is over the glass is back where it was; else only they move it. */
  screen: 'decisions' | 'light' | 'live' = 'light'
  private cameFrom: ChiefPro['screen'] | null = null
  /** The talk that is on waits for a word until then, and the microphone that is open in it. */
  private until = 0
  private silence?: NodeJS.Timeout
  private mic: { uploadId: string; isHeard: boolean; room: NodeJS.Timeout; lead?: NodeJS.Timeout; /** How often they began to speak into it. */ goes: number } | null = null
  /** The pages of a list that is still coming, and one that waits for a finger to lift. */
  private pages: Row[] = []
  private next: Row[] | null = null
  private isTouched = false
  private seenAt = 0
  /** When a pause ended their words, and whether they record a note to an agent, for which a clip waits. */
  private paused = 0
  private isNoting = false
  /** How often it was told there is nothing to say, and how many of those were words nobody made out. */
  ended = 0
  missed = 0
  private quiet = false
  private recording = false
  private clip: Clip | null = null
  /** Clips that are over: nothing more of one is taken. */
  private readonly over = new Set<number>()
  private readyAt = 0
  private toldAt = 0
  private shutBy: Over | null = null
  /** The computer made out a word in the recording that is open, or was last. */
  private hasWords = false
  private strays = 0
  /** When the person's last words ended, until an answer to them begins. */
  private asked = 0
  /** For each answer, how long the person waited: from their last word to its first sound, in ms. */
  readonly waits: number[] = []
  private uploads = 0
  private isNumbered = false

  /** The versions it was updated to, in order, and why it refused others. */
  readonly updates: string[] = []
  /** When the last of them was whole. */
  updatedAt = 0
  readonly refusedUpdates: string[] = []
  private image: { version: string; size: number; sha256: string; parts: Buffer[]; held: number } | null = null
  /** How its flash takes an image: so long for each slice, and none after so many bytes, of which it says nothing: it gives up after ten
   *  seconds, and that word is lost. */
  flash = { sliceMs: 0, stopsAt: Infinity }
  private written: Promise<void> = Promise.resolve()
  /** So much of an image is there, 0 with none on its way, and when it refused one last. */
  get isUpdating(): number { return this.image?.held ?? 0 }
  refusedAt = 0

  /** The cable it is on: a new one each time it is plugged in. */
  dial!: FakeDial

  /** [greeting]: what it says of itself, which an update changes. */
  private constructor(private readonly mac: string, private readonly greeting: Record<string, string>, private readonly backend: Mouth) {}

  /** `chief: null` is a Pro of before Chief. `fw`: the release it runs, and so it takes updates. */
  /** `lines: null`: one from before a tile was a line, and `v2` from when the microphone was open there from press to press. */
  static async open(options: { backend: Mouth; mac?: string; chief?: string | null; lines?: null | 'v1' | 'v2'; fw?: string }): Promise<ChiefPro> {
    const { chief, lines, ...board } = PRO
    const pro = new ChiefPro(options.mac ?? MACS.first, {
      ...board, ...(options.chief === null ? {} : { chief: options.chief ?? chief, ...(options.lines !== null && { lines: options.lines ?? lines }) }),
      ...(options.fw ? { fw: options.fw, hw: 'harness-pro', ota: 'v1' } : {}),
    }, options.backend)
    await pro.plugIn()
    return pro
  }
  /** On a new cable, knowing nothing of the last one but whether it was set quiet. */
  async plugIn(): Promise<void> {
    const isIt = (): boolean => this.dial === dial
    let dial: FakeDial | undefined
    dial = await FakeDial.open({
      mac: this.mac, settings: SETTINGS, capabilities: this.greeting,
      bytes: (type, payload) => { if (isIt()) this.bytes(type, payload) },
      json: (message) => { if (isIt()) this.told(message) },
    })
    this.dial = dial
  }

  get path(): string { return this.dial.path }
  /** How many decisions wait, as every frame of DECISIONS says, or null while the light is dim: before Chief was there, and once it
   *  is gone. */
  get waiting(): number | null {
    const last = this.dial.messages.findLast((m) => m.t === 'chief.list' || m.t === 'chief.gone')
    return last?.t === 'chief.list' ? last.total as number : null
  }
  /** How many times the light turned green. */
  get greens(): number { return this.dial.messages.filter((m) => m.t === 'chief.sent' && !m.to).length }
  get speaking(): boolean { return this.clip !== null }
  /** They hear it by now: a word of theirs stops it. */
  get isSpeaking(): boolean { return this.clip !== null && this.clip.began > 0 }

  async light(waiting: number, ms = 45_000): Promise<void> {
    try { await until(`${waiting} to wait`, () => this.waiting === waiting || null, ms, 50) } catch (error) {
      throw new Error(`${(error as Error).message} (it says ${this.waiting})`)
    }
  }
  /** Whether a talk is what it is to this Pro: v5 on. */
  private get isTalker(): boolean { return this.greeting.chief !== 'v3' && this.greeting.chief !== 'v4' }
  /** The talk that is on. */
  get talk(): Talk | null {
    const last = this.talks.at(-1)
    return last && !last.over ? last : null
  }
  get isListening(): boolean { return this.mic !== null && !this.isPausing }
  /** The agent they are on the line with. */
  get line(): string | null { return this.talk?.to ?? null }
  /** Both sides know lines. */
  get hasLines(): boolean { return this.greeting.lines !== undefined && this.dial.messages.findLast((m) => m.t === 'chief.ready' || m.t === 'chief.gone')?.lines === true }

  /** They want to hear what waits: the first, or the one at [light]. Before v5, a touch of a light that waits: 0 the big one, 1 to
   *  5 a small one, and with [agentId] a tile that waits on Live. */
  tap(light = 0, agentId?: string): void {
    if (this.isTalker) {
      if (light) return this.pick(this.rows[light].id)
      // A talk that is on would end by it: this one begins anew. With nothing said, Chief brings the first.
      if (this.talk) this.ends('tap')
      return this.touch()
    }
    this.thinking = 'touch'
    this.dial.send({ t: 'chief.control', op: 'next', id: light, ...(agentId ? { agentId } : {}) })
  }
  later(): void { this.dial.send({ t: 'chief.control', op: 'later', id: 0 }) }

  /** The second tap of two, as one does by habit: where the first has just ended the talk, it was for that one too (POD_SAW_MS). */
  touchAgain(): void { if (this.talk || Date.now() - (this.talks.at(-1)?.overAt ?? 0) > 400) this.touch() }
  /** A tap on the light, which they go to first where they are elsewhere: what it does goes by what is on. A story is faster than a finger:
   *  one that comes right after a talk's end means the next. */
  touch(): void {
    if (this.image) return
    if (this.screen !== 'light') this.swipe('light')
    if (this.wishes()) return
    this.seen()
    if (this.clip?.began) this.cut()
    else if (this.isOpen) this.shutsIt()
    else if (this.thinking && Date.now() - this.paused < LATE_TAP_MS) this.last('tap')
    else if (this.talk) this.ends('tap')
    else {
      this.begins('tap')
      this.dial.send({ t: 'chief.control', op: 'talk', id: 0 })
      this.open(TALK_MS)
      const { mic } = this
      mic!.lead = setTimeout(() => {
        if (this.mic === mic && !mic!.isHeard) this.dial.send({ t: 'chief.control', op: 'nothing', id: 0 })
      }, LEAD_MS)
    }
  }
  private tiled = { agentId: '', at: 0 }
  /** A press on that tile now would be the second of two quick ones, and is taken for one. */
  isByHabit(agentId: string): boolean { return this.tiled.agentId === agentId && Date.now() - this.tiled.at < TILE_TWICE_MS }
  /** A press on the tile of [agentId] on LIVE. They are on its line then, and the microphone is open, also where that one speaks, or is about to; a green one says first
   *  what is new. On the line that is on already it sends what they have said, at once, and that was it. Any other that was on is left: what they had said there goes. */
  tile(agentId: string): void {
    if (this.image) return
    if (this.screen !== 'live') this.swipe('live')
    if (this.wishes()) return
    if (!this.hasLines) throw new Error('no lines here: a press on a tile records a note')
    const now = Date.now()
    if (this.isByHabit(agentId)) return
    this.tiled = { agentId, at: now }
    this.seen()
    const isOn = this.line === agentId
    // Like a phone: the one key picks up and hangs up, whatever it does. What they were saying goes; what it was saying they have heard enough of; and a green one that had not begun
    // keeps its news.
    if (isOn) {
      if (this.isOpen) return this.closes()
      if (this.clip?.began) this.dial.send({ t: 'chief.played', id: this.clip.id, ok: false })
      return this.ends('tap')
    }
    const last = this.talks.at(-1)
    if (last?.to === agentId && last.over === 'silence' && now - last.overAt! < HUNG_UP_MS) return
    const isNew = this.news.includes(agentId)
    const tells = (): void => this.dial.send({ t: 'chief.control', op: isNew ? 'next' : 'talk', id: 0, to: agentId })
    // On the board the last of what they said to the one before may still be on its way as the press is told.
    const isBefore = this.isSlow && this.line !== null && this.mic !== null
    if (isBefore) tells()
    if (this.talk) this.leaves()
    this.begins('tap', agentId)
    if (!isBefore) tells()
    if (isNew) {
      this.thinks('touch')
      const { talk } = this
      this.isNews = setTimeout(() => { if (this.talk === talk && !this.clip?.began) this.ends('silence') }, NEWS_MS)
      return
    }
    this.open(TALK_MS)
  }
  /** A press on another tile is told before the end of the recording on the line that was open. */
  isSlow = false
  /** When the speaker said its last word. */
  /** They press the tile of the open line, or leave LIVE: what they have said goes at once, and the line is over with that. Their own ear may have missed a low yes, so
   *  that with nothing said is for the computer to tell. */
  private closes(): void {
    this.dial.send({ t: 'chief.control', op: 'last', id: 0, by: 'tap' })
    this.shut('voice.end')
    this.ends('tap')
  }
  /** A turn of theirs on a line is over, and the next recording begins in the same moment: nobody thinks there, and the twenty seconds begin anew. */
  private turns(last: number): void {
    this.owed.push(this.until)
    this.shut('voice.end')
    this.hasSpoken = true
    this.asked = last
    this.open(TALK_MS)
  }
  /** What was left of the twenty seconds before each turn of theirs on this line, of which it is not known yet whose words they were. */
  private owed: number[] = []
  /** The computer has made out one of them: words that were not theirs give nobody more time. */
  private turned(renews: boolean): void {
    const left = this.owed.shift()
    if (left === undefined || renews || !this.mic || this.mic.isHeard) return
    this.until = Math.min(this.until, left)
    if (this.until <= Date.now()) this.ends('silence')
    else this.forgets(this.until - Date.now())
  }
  /** They pressed another tile: what they were saying goes to whom they said it, and what was being said stops. Only a talk with Chief is told to be over. */
  private leaves(): void {
    const { talk, clip } = this
    if (this.mic) this.shut(talk!.to || this.mic.isHeard ? 'voice.end' : 'voice.abort')
    if (clip?.began) this.dial.send({ t: 'chief.played', id: clip.id, ok: false })
    if (!talk!.to) return this.ends('tap')
    this.drop()
    clearTimeout(this.silence)
    clearTimeout(this.isNews)
    this.thinking = this.shutBy = null
    this.hasSpoken = false
    this.owed = []
    talk!.over = 'tap'
    talk!.overAt = Date.now()
  }
  /** A stroke up on the tile: what they are saying is thrown away, and the line with it. */
  strokeUp(): void {
    if (!this.line || !this.mic) return
    this.shut('voice.abort')
    this.ends('tap')
  }
  private get isOpen(): boolean { return this.mic !== null }
  private shutsIt(): void { if (this.mic?.isHeard) this.last('tap'); else this.ends('tap') }
  /** The microphone is shut for good: what they said is answered, only that opens it again, and with no answer the talk is over. */
  private last(by: Over): void {
    this.dial.send({ t: 'chief.control', op: 'last', id: 0, by: by === 'silence' ? 'time' : 'tap' })
    if (this.mic) this.release()
    // Once more within a second means the same.
    if (!this.shutBy) this.paused = Date.now()
    this.shutBy = by
  }
  /** The talk that is on ends, as nobody says a word any more, which is at once here: until it is over, what comes from the agents waits. */
  hangUp(): void { if (this.talk && !this.clip?.began) this.ends('silence') }
  /** They tap it shut. After that Chief begins nothing by himself for ten minutes. */
  tapsShut(): void { if (this.talk && !this.clip?.began) this.ends('tap') }
  /** They tapped it and shut the microphone: for ten minutes Chief begins none by itself, and a tap is answered as ever. Quiet is another thing: then nothing is
   *  said but what they ask. */
  async wantsNone(): Promise<void> {
    this.tap()
    await until('it to listen', () => this.isListening || null, 20_000, 20)
    this.tapsShut()
    await sleep(300)
  }
  /** They record a note to an agent, on its tile of Live, until the function ends it. A talk that is on waits for it, and goes on. */
  note(agentId: string): () => void {
    this.seen()
    if (this.mic?.isHeard) this.release()
    this.shut('voice.abort')
    clearTimeout(this.silence)
    this.isNoting = true
    const uploadId = `note-${++this.uploads}`
    this.dial.send({ t: 'voice.begin', agentId, lang: 'en', sr: 16_000, uploadId })
    for (const frame of heardClip()) this.dial.audio(this.numbered(frame))
    return () => {
      this.isNoting = false
      this.dial.send({ t: 'voice.end', uploadId })
      if (this.clip) this.spoken(this.clip, 0)
      else if (this.talk && !this.thinking) this.open(TALK_MS)
    }
  }
  /** A finger on the row of DECISIONS at [place]: what it picks as it lifts is the row they saw, and nothing moves under it. */
  finger(place: number): () => string {
    const row = this.rows[place]
    if (!row) throw new Error(`no row ${place} of ${this.rows.length}`)
    this.isTouched = true
    return () => {
      this.isTouched = false
      this.pick(row.id)
      if (this.next) this.draw(this.next)
      return row.id
    }
  }
  /** A tap on the mode, at the top right of DECISIONS: it shows the next at once, and the picks go with a tap to Ask. Nothing is said to it. What Chief is
   *  saying goes on, as with any look at another screen. */
  tapMode(): void {
    if (this.screen !== 'decisions') this.swipe('decisions')
    const now = Date.now()
    if (!this.mode || !this.isThere || now - this.tappedMode < MODE_TWICE_MS) return
    this.tappedMode = now
    this.seen()
    this.mode = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]!
    clearTimeout(this.standing)
    // Nobody said so by then: it is the one the computer has.
    this.standing = setTimeout(() => this.settles(), MODE_STANDS_MS)
    this.dial.send({ t: 'chief.control', op: 'mode', id: 0, mode: this.mode })
  }
  private settles(): void {
    clearTimeout(this.standing)
    this.standing = undefined
    this.mode = this.toldMode
  }
  /** A tap on the row of [decision]. */
  pick(decision: string): void {
    if (this.wishes()) return
    this.seen()
    if (this.clip?.began) this.dial.send({ t: 'chief.played', id: this.clip.id, ok: false })
    this.drop()
    this.shut('voice.abort')
    if (!this.talk) this.begins('row')
    this.thinks('touch')
    this.dial.send({ t: 'chief.control', op: 'next', id: 0, decision })
  }
  private thinks(why: 'voice' | 'touch'): void {
    this.thinking = why
    clearTimeout(this.silence)
    this.silence = setTimeout(() => this.ends('silence'), THINK_MS)
  }
  /** Their swipe, or the side button. */
  swipe(screen: ChiefPro['screen']): void {
    const isLeft = this.screen === 'light' && screen !== 'light', isElsewhere = this.screen !== screen
    this.screen = screen
    this.seen()
    if (isElsewhere && this.hasLines) this.dial.send({ t: 'chief.control', op: 'screen', id: 0, screen })
    // Off LIVE the line is closed: what they had said goes, and what the agent was saying stops.
    if (this.line && screen !== 'live') {
      if (this.clip?.began) this.dial.send({ t: 'chief.played', id: this.clip.id, ok: false })
      if (this.mic) this.closes()
      else this.ends('tap')
      return
    }
    if (isLeft) this.cameFrom = null
    // Chief hears them on the light alone. What they said until then is answered.
    if (isLeft && this.mic) this.shutsIt()
  }
  private get isThere(): boolean { return this.dial.messages.findLast((m) => m.t === 'chief.ready' || m.t === 'chief.gone')?.t === 'chief.ready' }
  private wish = 0
  private heldUntil = 0
  private early = 0
  /** A tap while Chief is away begins nothing, and is told each time. */
  private wishes(): boolean {
    if (!this.isTalker || this.isThere) return false
    if (!this.dial.messages.some((m) => m.t === 'chief.ready')) {
      this.early = Date.now()
      this.wish = this.early + EARLY_MS
      return true
    }
    this.dial.send({ t: 'chief.control', op: 'seen', id: 0 })
    this.wish = Date.now() + WISH_MS
    return true
  }
  /** So much later, by the clock of the world it is in. */
  passes(ms: number): void { this.seenAt -= Math.max(0, ms) }
  /** They touched it: told once in half a minute. */
  private seen(): void {
    if (!this.isTalker || !this.isThere || Date.now() - this.seenAt < 30_000) return
    this.seenAt = Date.now()
    this.dial.send({ t: 'chief.control', op: 'seen', id: 0 })
  }

  private begins(by: Talk['by'], to?: string): void {
    this.talks.push({ by, at: Date.now(), ...(to !== undefined && { to }) })
    this.cameFrom = by === 'tap' || to !== undefined ? null : by === 'row' ? 'decisions' : this.screen
    if (to === undefined) this.screen = 'light'
  }
  /** The talk is over; [by] is told, but for one that is lost or went on at another Pro, as the computer knows of that itself. */
  private ends(by: Over | 'lost' | 'elsewhere'): void {
    const { talk } = this
    if (by === 'elsewhere' && this.clip?.began) this.dial.send({ t: 'chief.played', id: this.clip.id, ok: false })
    // On a line a low word that its own ear missed may still be made out: it goes to whom it was said.
    this.shut(talk?.to && by === 'silence' ? 'voice.end' : 'voice.abort')
    clearTimeout(this.silence)
    clearTimeout(this.isNews)
    this.owed = []
    this.thinking = this.lit = this.shutBy = null
    this.drop()
    if (!talk) return
    this.hasSpoken = false
    if (this.cameFrom && this.screen === 'light') this.screen = this.cameFrom
    this.cameFrom = null
    talk.over = by
    talk.overAt = Date.now()
    if (by !== 'lost' && by !== 'elsewhere') this.dial.send({ t: 'chief.control', op: 'over', id: 0, by })
  }
  /** The microphone opens, for [ms] with nobody speaking, and sends the room. */
  private open(ms: number): void {
    const uploadId = `chief-${++this.uploads}`
    this.until = Date.now() + ms
    this.hasWords = false
    this.opened.push(Date.now())
    this.dial.send({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId, ...(this.line && { to: this.line }) })
    this.mic = { uploadId, isHeard: false, goes: 0, room: setInterval(() => this.dial.audio(Buffer.alloc(200 * 32)), 200) }
    this.forgets(ms)
  }
  /** So long with no word, and the talk is over. */
  private forgets(ms: number): void {
    clearTimeout(this.silence)
    this.silence = setTimeout(() => this.ends('silence'), ms)
  }
  private shut(how: 'voice.end' | 'voice.abort'): void {
    const { mic } = this
    if (!mic) return
    clearInterval(mic.room)
    clearTimeout(mic.lead)
    this.mic = null
    this.dial.send({ t: how, uploadId: mic.uploadId, ...(how === 'voice.end' && { heard: mic.isHeard }) })
  }

  /** They hold its light: quiet, or no more, on every Pro of theirs. A talk is over with it, and nothing is said (firmware 0.1.6424). */
  holdLight(): void {
    this.seen()
    this.quiet = !this.quiet
    this.ends('lost')
    this.heldUntil = Date.now() + WISH_MS
    this.dial.send({ t: 'chief.control', op: this.quiet ? 'quiet' : 'voice', id: 0, by: 'hold' })
  }
  /** They make Chief quiet, or end that: a hold, for as many as it takes. It is the person's, on every Pro of theirs. */
  setQuiet(quiet: boolean): void {
    this.seen()
    this.quiet = quiet
    if (quiet) this.ends('lost')
    this.dial.send({ t: 'chief.control', op: quiet ? 'quiet' : 'voice', id: 0, by: 'hold' })
  }
  /** A touch while Chief talks: it stops, there. */
  cut(): void {
    const { clip } = this
    this.dial.send({ t: 'chief.control', op: 'stop', id: clip?.id ?? 0 })
    if (!clip) return
    this.drop()
    if (clip.began) this.dial.send({ t: 'chief.played', id: clip.id, ok: false })
    if (this.isTalker && this.talk) this.open(TALK_MS)
  }
  /** The clip is over, however far it was. */
  private drop(): void {
    if (!this.clip) return
    clearTimeout(this.clip.dry)
    this.over.add(this.clip.id)
    this.clip = null
  }
  /** The held clip reaches its end. */
  finish(): void {
    const { clip } = this
    if (!clip?.landed) throw new Error('no clip to finish')
    this.drop()
    this.play(clip)
  }

  /** The person speaks to Chief. What they say is what the fake backend's speech to text is set to by the test. [gain]: of their voice, which
   *  is lower from further off. */
  speak(gain = 1): string {
    const uploadId = this.press(false, gain), last = Date.now(), { mic } = this
    const ends = (): void => { this.pausing = null; this.release(uploadId, last); this.paused = Date.now() }
    if (!PAUSED_MS || !this.isTalker) { ends(); return uploadId }
    this.pausing = mic
    for (let ms = 0; ms < HUSH_MS; ms += 50) this.dial.audio(Buffer.alloc(50 * 32))
    this.dial.send({ t: 'chief.control', op: 'pause', id: 0 })
    // The computer may know that they are not through, and has it listen on: to the room, while they think.
    if (mic) mic.room = setInterval(() => this.dial.audio(Buffer.alloc(200 * 32)), 200)
    const waits = (ms: number): void => void setTimeout(() => {
      if (this.mic !== mic) return
      const left = this.heldUntilThen - Date.now()
      if (left > 0) waits(left); else ends()
    }, ms)
    waits(PAUSED_MS)
    return uploadId
  }
  /** [frame] with the number of what they say in it (fakeBackend.ts). */
  private numbered(frame: Buffer): Buffer {
    const pcm = Buffer.from(frame), number = this.backend.textNumber()
    for (let at = 0; at + 320 <= pcm.length; at += 320) for (let i = 0; i < 16; i++) pcm.writeInt16LE((pcm.readInt16LE(at + i * 2) & ~1) | number >> i & 1, at + i * 2)
    return pcm
  }
  /** Their voice, from where they begin until they stop: 0.4 s, and as much again for each twenty letters behind the first thirty. */
  private voice(): Buffer[] {
    const letters = lettersOf((this.backend.speech ?? '').split(' … ')[this.mic!.goes++] ?? '')
    return Array.from({ length: Math.max(1, Math.ceil((letters - 10) / 20)) }).flatMap(() => heardClip())
  }
  /** The recording in which they have said it, and which is about to end. */
  private pausing: unknown = null
  get isPausing(): boolean { return this.mic !== null && this.mic === this.pausing }
  /** As `speak`, and as long as a real Pro takes: only a pause tells it that a word was their last, and the microphone is open through it, or until the computer says
   *  that they are through. [stops]: how long they stop on the way, for each time they do: with one too long for it their words are cut there. */
  async speakOut(...stops: number[]): Promise<string> {
    const uploadId = this.press(), { mic } = this
    let last = Date.now()
    for (const stop of [...stops, Infinity]) {
      let isTold = false
      for (let ms = 50; ms <= stop; ms += 50) {
        await sleep(Math.max(0, last + ms - Date.now()))
        if (this.mic !== mic) return uploadId
        this.dial.audio(Buffer.alloc(50 * 32))
        if (ms >= HUSH_MS && !isTold) {
          isTold = true
          this.dial.send({ t: 'chief.control', op: 'pause', id: 0 })
        }
        if (ms >= PAUSE_MS && Date.now() >= this.heldUntilThen) {
          this.release(uploadId, last)
          this.paused = Date.now()
          return uploadId
        }
      }
      for (const frame of this.voice()) this.dial.audio(this.numbered(frame))
      if (isTold) this.dial.send({ t: 'chief.control', op: 'resume', id: 0 })
      last = Date.now()
    }
    return uploadId
  }
  /** The microphone opens, and what it hears goes out. In a talk it is open already, and where Chief is speaking or none is on they
   *  touch the light first. [isLoud]: the room goes on after their words, and this Pro hears no pause in it. */
  press(isLoud = false, gain = 1): string {
    if (this.isTalker) {
      if (!this.mic && this.screen === 'live') throw new Error('no microphone to speak into: nobody pressed a tile')
      if (!this.mic) this.touch()
      const { mic } = this
      if (!mic || this.isPausing) throw new Error('no microphone to speak into: the light thinks')
      mic.isHeard = true
      clearInterval(mic.room)
      clearTimeout(mic.lead)
      clearTimeout(this.silence)
      // Chief was about to speak: the person comes first.
      if (this.clip && !this.clip.began) this.drop()
      for (const frame of this.voice()) this.dial.audio(this.numbered(gain === 1 ? frame : raised(frame, gain)))
      if (isLoud) mic.room = setInterval(() => this.dial.audio(Buffer.alloc(200 * 32)), 200)
      return mic.uploadId
    }
    const uploadId = `chief-${++this.uploads}`
    this.recording = true
    this.dial.send({ t: 'voice.begin', agentId: '@chief', lang: 'en', sr: 16_000, uploadId })
    for (const frame of heardClip()) this.dial.audio(this.numbered(frame))
    return uploadId
  }
  /** The note ends. [last]: when their last word was. */
  release(uploadId = this.mic?.uploadId, last = Date.now()): void {
    // Ended by the computer a moment before.
    if (this.isTalker && !this.mic) return
    if (this.line) return this.turns(last)
    this.recording = false
    this.thinking = 'voice'
    this.hasSpoken = true
    this.asked = last
    if (this.isTalker) {
      this.shut('voice.end')
      return this.thinks('voice')
    }
    this.dial.send({ t: 'voice.end', uploadId })
  }

  /** The next clip played whole since [since] (an index of `heard`). */
  async says(since = this.heard.length, ms = 45_000, what = 'Chief to speak'): Promise<Heard> {
    return until(`${what} (played: ${JSON.stringify(this.heard.map((h) => h.text))}, refused: ${JSON.stringify(this.refused)})`, () => this.heard[since] ?? null, ms, 50)
  }

  /** The cable is pulled: what it was hearing and saying is gone, and so is its light. It has its next port before the last one
   *  goes, so that the two never have one name: a computer that was still opening the last one greeted it. */
  async lose(): Promise<void> {
    const { dial } = this
    this.forget()
    this.isNumbered = false
    await this.plugIn()
    await dial.close()
  }
  private forget(): void {
    this.image = null
    // A computer's Chief counts its clips from the start again (firmware/main/app/pro_app.c pro_app_chief_ready).
    this.over.clear()
    if (this.isTalker) this.ends('lost')
    this.isNoting = this.isTouched = false
    this.news = []
    this.drop()
    this.recording = false
    this.thinking = null
    this.asked = 0
  }
  close(): Promise<void> {
    this.forget()
    return this.dial.close()
  }

  private told(message: DialMessage): void {
    // The daemon numbers what it sends a Pro it has welcomed. One without a number is from a daemon that never did, so the
    // last one is gone: the Pro greets again at once, not at its next keepalive (firmware/main/cable/pro_cable.c track_seq).
    if (message.t === 'welcome') this.isNumbered = typeof message.seq === 'number'
    else if (this.isNumbered && message.seq === undefined) {
      this.isNumbered = false
      this.forget()
      this.dial.reboot()
    }
    if (message.t === 'fw.offer') return this.offered(message)
    // Asked to greet, it does at once, in a session or not (from firmware 0.1.6419).
    if (message.t === 'hello') { this.dial.greets(); return }
    // Too much at once resets the real one, and a talk is over with that (#4851).
    // A computer that says hello, for the first time or again, knows of no talk from before it.
    if (message.t === 'chief.ready' || (message.t === 'welcome' && Date.now() - this.toldAt > 3_000)) this.readyAt = Date.now()
    this.toldAt = Date.now()
    const { talk } = this
    // A frame alone is one the computer stopped after, as it heard of the talk. Of one from before it started again it never does.
    if (this.isTalker && talk && talk.at > this.readyAt && Date.now() - talk.at > ON_ITS_WAY_MS && LISTS.has(String(message.t))) {
      const how = `${Date.now() - talk.at} ms into a talk that ${talk.by} began, as it ${this.clip?.began ? 'speaks' : this.thinking ? 'thinks' : this.mic ? 'listens' : 'waits'}, ${this.dial.messages.slice(-9).map(({ t }) => t).join(' ')}`
      setTimeout(() => { if (this.talk === talk && ++this.strays % 3 === 0) this.broken.push(`${message.t}, ${how}`) }, 500)
    }
    // Words for the glass are in no frame of Chief's but DECISIONS.
    if (typeof message.t === 'string' && message.t.startsWith('chief.') && ['text', 'say', 'question'].some((key) => key in message)) this.broken.push(`${message.t} carries text`)
    if (message.t === 'chief.list') this.listed(message)
    if (message.t === 'chief.over' && this.talk) this.ends('elsewhere')
    if (message.t === 'chief.news') this.turnsGreen(message.ids)
    if (message.t === 'chief.sent' && message.to !== undefined) {
      if (typeof message.to !== 'string') this.broken.push(`chief.sent ${JSON.stringify(message)}`)
      else this.sentTo.push({ to: message.to, at: Date.now() })
    } else if (message.t === 'chief.sent' && this.isTalker && typeof message.id === 'string') {
      this.decided.push(message.id)
      this.draw(this.rows.filter(({ id }) => id !== message.id))
    }
    // A note to Chief is over when its words are in: no text comes back, and no error.
    if (message.t === 'voice.error') this.broken.push(`voice.error ${JSON.stringify(message)}`)
    if (message.t === 'voice.transcript' && message.agentId === '@chief' && message.text) this.broken.push('voice.transcript carries what was said')
    // Where they are, from each start of a Chief on.
    if (message.t === 'chief.ready' && this.hasLines) this.dial.send({ t: 'chief.control', op: 'screen', id: 0, screen: this.screen })
    // As the firmware does: a Pro that shows quiet says so to each session. Only how it shows: the computer keeps the person's record.
    if (message.t === 'chief.ready' && this.quiet) this.dial.send({ t: 'chief.control', op: 'quiet', id: 0 })
    if (message.t === 'chief.ready' && this.early) {
      const isSoon = Date.now() - this.early < EARLY_MS
      this.early = 0
      if (isSoon && !this.talk) this.touch()
    }
    // What it was asked or was saying is over with it.
    if (message.t === 'chief.gone') {
      if (this.isTalker) this.ends('lost')
      this.thinking = null
      this.drop()
    }
    if (message.t === 'chief.end') {
      this.ended++
      if (this.isTalker ? message.renews !== true : message.missed === true) this.missed++
      // Of a line it says whose: the microphone is open by now, and only how long it stays so is told. One that is late for a line that is over means nothing.
      if (message.to !== undefined && message.to !== this.line) return
      if (this.line && message.to === undefined) this.broken.push('chief.end on a line, and not whose')
      if (this.line && this.thinking === null) return this.turned(message.renews === true)
      const isDue = this.isTalker && this.thinking !== null && this.talk !== null
      this.thinking = null
      const by = this.shutBy
      this.shutBy = null
      // Twenty seconds anew, where a word was made out, or what is left of them.
      if (isDue && by) this.ends(by)
      // A green one that has nothing to say after all listens.
      else if (isDue) this.goesOn(this.line || (message.renews === true && this.hasWords) ? TALK_MS : this.until - Date.now())
    }
    if (message.t === 'chief.heard' && message.hold === true) {
      // No word: their sentence is not finished, and the pause begins anew.
      if (!this.hasWords) this.broken.push('chief.heard hold, and no word of theirs was made out in this recording')
      else if (this.mic) this.heldUntilThen = Date.now() + HELD_MS
    } else if (message.t === 'chief.heard') {
      this.hasWords = true
      // In a loud room its own ear hears a voice all the time: the computer says when they are done.
      if (message.over === true && this.mic?.isHeard) {
        this.paused = Date.now()
        this.release()
      }
    }
    if (message.t !== 'chief.say') return
    const { id, answer } = message
    if (this.image) this.broken.push('chief.say while an image is on its way')
    const listen = this.isTalker ? message.ends !== true : message.listen
    if (this.isTalker && 'listen' in message) this.broken.push('chief.say still says listen')
    if (!Number.isSafeInteger(id) || (id as number) <= 0) { this.broken.push(`chief.say id ${JSON.stringify(id)}`); return }
    // The same clip once more, before its last frame: only whether the microphone opens after it is new.
    if (this.clip && this.clip.id === id) {
      if (this.clip.landed) this.broken.push(`chief.say ${id as number} once more, after its last frame`)
      this.clip.listen = listen === true
      return
    }
    const refuse = (why: string) => {
      this.refused.push({ id: id as number, why })
      this.dial.send({ t: 'chief.ack', id: id as number, offset: -1 })
    }
    if (this.over.has(id as number)) return refuse('that clip is over')
    const to = message.to as string | undefined
    if (to !== undefined && (typeof to !== 'string' || !this.hasLines)) this.broken.push(`chief.say to ${JSON.stringify(to)}, and ${this.hasLines ? 'that is no agent' : 'no line is known here'}`)
    if (to !== undefined && this.screen !== 'live') return refuse('they are not on LIVE')
    // An agent speaks on its own open line alone. Of one that was closed just now it may have been on its way.
    if (to !== undefined && this.line !== to) {
      const was = this.talks.findLast((one) => one.to === to)
      if (!was || Date.now() - (was.overAt ?? 0) > LINE_LATE_MS) this.broken.push(`chief.say to ${to}, whose line is not open`)
      return refuse(this.line ? 'they are on another line' : 'its line is not open')
    }
    if (this.talk && (this.line ?? undefined) !== to) return refuse('they are on a line')
    if (this.isTalker && !this.isThere) {
      if (answer || message.ends !== true || Date.now() > this.wish) return refuse('Chief is away')
      this.wish = this.early = 0
    }
    // One of which nothing was said yet gives way to the next; one that is being said does not (firmware/main/app/pro_app.c).
    if (this.clip?.began) return refuse('already speaking')
    if (this.recording || this.mic?.isHeard) return refuse('the person is talking')
    if (answer && !this.thinking && to === undefined) return refuse('an answer to nothing')
    if (!answer && message.ends === true && Date.now() <= this.heldUntil) {
      this.heldUntil = 0
    } else if (this.isTalker) {
      if (!answer && this.thinking && to === undefined) return refuse('the light thinks, and this is no answer')
      // Quiet is Chief's: an agent that they spoke to on LIVE answers.
      if (!answer && !this.talk && to === undefined && (this.quiet || this.isTouched)) return refuse(this.quiet ? 'quiet' : 'a finger is on it')
    } else if (this.quiet && !answer && this.thinking !== 'touch') return refuse('quiet')
    this.shutBy = null
    // From v5 on the light thinks until the clip begins: one that never does leaves the person's turn to the next.
    if (!this.isTalker) this.thinking = null
    this.drop()
    this.clip = { id: id as number, total: 0, parts: [], held: 0, answer: answer === true, listen: listen === true, landed: false, began: 0, lasts: 0, still: 0, ...(typeof message.about === 'string' ? { about: message.about } : {}), ...(to !== undefined && { to }) }
  }

  /** A page of DECISIONS: drawn once its last is there. */
  private listed({ total, at, items, mode }: DialMessage): void {
    const rows = items as Row[], fits = (text: unknown, most: number) => typeof text === 'string' && text !== '' && Buffer.byteLength(text) <= most
    if (at === 0) this.pages = []
    if (!Array.isArray(rows) || rows.length > ROWS.page || (total as number) > ROWS.most || at !== this.pages.length || this.pages.length + rows.length > (total as number)
      || !rows.every((row) => fits(row.id, ROWS.id) && fits(row.topic, ROWS.words) && fits(row.agent, ROWS.words) && (row.since === undefined || Number.isInteger(row.since)) && (row.pick === undefined || (mode !== 'ask' && fits(row.pick, 4 * ROWS.pick) && [...row.pick].length <= ROWS.pick)))
      // One from before the modes names none.
      || (mode !== undefined && !MODES.includes(mode as Mode))) {
      this.broken.push(`chief.list ${JSON.stringify({ total, at, items, mode })}`)
      return
    }
    this.pages.push(...rows)
    if (this.pages.length !== total) return
    // One that was on its way as they tapped still has the mode before: the tapped one stands, and gives way once its three seconds are over.
    this.toldMode = (mode as Mode | undefined) ?? null
    if (!this.standing || this.mode === this.toldMode) this.settles()
    this.draw(this.pages)
  }
  private draw(rows: Row[]): void {
    this.next = this.isTouched ? rows : null
    if (!this.isTouched) this.held = [...rows]
  }
  /** The green keys, whole each time. A new one chimes where they look at LIVE and nobody talks there, they or an agent: also while the words of theirs are made out that it answers. */
  private turnsGreen(ids: unknown): void {
    if (!Array.isArray(ids) || ids.length > MOST_NEWS || new Set(ids).size < ids.length || !ids.every((id) => typeof id === 'string' && id !== '')) { this.broken.push(`chief.news ${JSON.stringify(ids)}`); return }
    const { talk } = this
    if (talk?.to && ids.includes(talk.to) && Date.now() - talk.at > LINE_LATE_MS) this.broken.push(`chief.news has ${talk.to}, whose line is open`)
    if (this.screen === 'live' && !this.mic && !this.clip?.began) this.chimes.push(...ids.filter((id) => !this.news.includes(id)))
    this.news = ids
  }
  /** Chief has said it, or has nothing to say: the microphone opens, for [ms] with nobody speaking. */
  private goesOn(ms: number): void {
    // Who went elsewhere has heard it out.
    if (this.screen !== (this.line ? 'live' : 'light')) this.ends('tap')
    else if (ms <= 0) this.ends('silence')
    else this.open(ms)
  }

  private bytes(type: number, payload: Uint8Array): void {
    if (type === CableType.Pcm) this.sound(Buffer.from(payload))
    else if (type === CableType.Fw) this.slice(Buffer.from(payload))
  }

  private offered({ version, size, sha256 }: DialMessage): void {
    if (this.image || !this.greeting.ota) return
    if (this.mic || this.recording || this.isNoting) {
      this.refusedUpdates.push('busy')
      this.dial.send({ t: 'fw.error', message: 'busy' })
      return
    }
    if (this.clip) this.broken.push('an image began over what Chief was saying')
    this.drop()
    this.image = { version: String(version), size: Number(size), sha256: String(sha256), parts: [], held: 0 }
    this.dial.send({ t: 'fw.accept' })
  }
  private slice(frame: Buffer): void {
    const { image } = this
    if (!image || frame.readUInt32LE(0) !== image.held) return
    image.parts.push(frame.subarray(4))
    image.held += frame.length - 4
    if (image.held > this.flash.stopsAt) {
      setTimeout(() => { if (this.image === image) this.image = null }, 10_000)
      return
    }
    if (!this.flash.sliceMs) return this.wrote(image, image.held)
    const held = image.held
    this.written = this.written.then(() => sleep(this.flash.sliceMs)).then(() => { if (this.image === image) this.wrote(image, held) })
  }
  private wrote(image: NonNullable<ChiefPro['image']>, held: number): void {
    this.dial.send({ t: 'fw.progress', written: held })
    if (held < image.size) return
    this.image = null
    const whole = Buffer.concat(image.parts)
    const inside = whole.subarray(0x30, 0x50).toString('latin1').split('\0')[0]
    const why = createHash('sha256').update(whole).digest('hex') !== image.sha256 ? 'sha256 mismatch'
      : inside !== image.version ? 'image version does not match offer' : null
    if (why) {
      this.refusedUpdates.push(why)
      this.refusedAt = Date.now()
      this.dial.send({ t: 'fw.error', message: why })
      return
    }
    this.dial.send({ t: 'fw.done' })
    this.updates.push(image.version)
    this.updatedAt = Date.now()
    // It starts again on the new image, which has Chief when its sources do.
    this.greeting.fw = image.version
    if (whole.includes('chief.say')) this.greeting.chief = PRO.chief
    this.dial.reboot()
  }

  private sound(frame: Buffer): void {
    const bytes = frame.length - 12
    if (bytes < 0 || bytes > 4_096 || bytes % 2) { this.broken.push(`speech frame of ${frame.length} bytes`); return }
    const [id, offset, total] = [frame.readUInt32LE(0), frame.readUInt32LE(4), frame.readUInt32LE(8)]
    const ack = (at: number) => this.dial.send({ t: 'chief.ack', id, offset: at })
    const { clip } = this
    if (!clip || clip.id !== id || clip.landed) return ack(-1)
    const end = offset + bytes
    // Its length is 0 until the last frame, which has it, and alone may bring no sound. A v3 was told it with every frame.
    const isWrong = this.greeting.chief === 'v3' ? !total || end > total || (clip.total && clip.total !== total) : total ? end !== total : !bytes
    if (isWrong || Math.max(end, total) > MAX_CLIP || total % 2 || offset > clip.held) {
      this.broken.push(`speech ${id} offset ${offset} bytes ${bytes} total ${total} held ${clip.held}`)
      this.drop()
      return ack(-1)
    }
    clip.total = total
    if (offset === clip.held) {
      clip.parts.push(frame.subarray(12))
      clip.held = end
    }
    ack(clip.held)
    clip.landed = clip.held === total
    this.spoken(clip, bytes)
  }
  /** [clip] with [more] bytes that just came: as far as it can be said now. */
  private spoken(clip: Clip, more: number): void {
    if (this.isNoting) return
    this.speaks(clip, more)
    if (!clip.landed) return
    clearTimeout(clip.dry)
    if (this.hold) return
    this.drop()
    this.play(clip)
  }

  /** The speaker, with [more] bytes that just came: it begins, goes on, or stands still until more comes. A clip that has
   *  landed is said in no time here: only what the person waits for is on the clock. */
  private speaks(clip: Clip, more: number): void {
    const now = Date.now()
    if (!clip.began) {
      if (clip.held < BEGINS && clip.held !== clip.total) return
      clip.began = clip.lasts = now
      more = clip.held
      if (clip.answer && this.asked) this.waits.push(now - this.asked)
      if (clip.answer) this.asked = 0
      if (this.isTalker) {
        // The microphone that heard nothing gives way to it; and with none on, Chief begins the talk.
        this.shut('voice.abort')
        clearTimeout(this.silence)
        this.thinking = null
        this.lit = clip.about ?? null
        clearTimeout(this.isNews)
        if (!this.talk && this.isThere) this.begins(clip.to === undefined ? 'chief' : 'agent', clip.to)
      }
    }
    clip.still += Math.max(0, now - clip.lasts)
    clip.lasts = Math.max(clip.lasts, now) + more / 32
    clearTimeout(clip.dry)
    clip.dry = setTimeout(() => {
      if (this.clip !== clip) return
      this.drop()
      this.refused.push({ id: clip.id, why: 'nothing more of it came' })
      this.dial.send({ t: 'chief.played', id: clip.id, ok: false })
      if (this.isTalker) this.goesOn(TALK_MS)
    }, clip.lasts - now + DRY_MS)
  }

  /** They said something in this talk, and have heard nothing since. */
  private hasSpoken = false
  private play(clip: Clip): void {
    // To words that were made out late the answer comes into an open microphone, and nothing on the cable says that it is one.
    const answer = clip.answer || this.hasSpoken
    this.hasSpoken = false
    this.heard.push({ id: clip.id, text: wordsIn(Buffer.concat(clip.parts)), ...(clip.to !== undefined && { to: clip.to }), answer, listen: clip.listen, bytes: clip.total, began: clip.began, still: Math.round(clip.still) })
    this.dial.send({ t: 'chief.played', id: clip.id, ok: true })
    if (!this.isTalker || !this.talk) return
    if (clip.listen) this.goesOn(TALK_MS)
    else this.ends('end')
  }
}
