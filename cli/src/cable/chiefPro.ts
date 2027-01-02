/**
 * Chief at the computer's end of a Harness Pro (devices/harness-pro/docs/chief.md, "On the cable"): its frames each way,
 * and the clip Chief speaks, byte by byte. One ChiefPro a Pro that said `chief: v5`, made by its session
 * (cableSession.ts); one ChiefDesk for them all, between them and Chief's process (services/devicesListener.ts). Every
 * other board, and a Pro that does not say it, never reaches this file.
 *
 * What Chief says is the person's and their agents' business: no line here holds a word of it, only lengths and times.
 */
import { randomInt, randomUUID } from 'node:crypto'
import { isSame, moreIn } from '../chief/shared/toldAgain.js'
import { AWAY, OUT } from '../chief/standby.js'
import { listenedOutSaid, usedUpSaid } from '../chief/usedUp.js'
import { MODES, type ChiefClip, type ChiefLine, type ChiefRead, type ChiefRow, type Mode, type ProState, type VoiceAccess } from '../chief/types.js'
import { errorKind } from '../lib/log.js'
import { Ahead } from './chiefAhead.js'
import type { ChiefFace } from './chiefFace.js'
import { Speech } from './chiefSpeech.js'
import { digestOf, percentOf } from './chiefVolume.js'

/** Whom a Pro names when the person talks to Chief: no agent has this id. */
export const CHIEF = '@chief'

/** The most sound in one frame, beside its header of three numbers. */
const PART_BYTES = 4_096
/** A frame of sound is answered in about 25 ms. One that is not within this is sent once more, and at once when the Pro says that it
 *  lost something (`lost`): it speaks with a quarter of a second in hand, and after a whole one had stood still for most of it. Each
 *  time in a row it waits twice as long, so that a Pro that hangs is not flooded. */
const ACK_MS = 120
const ACK_MOST_MS = 1_000
/** The Pro tells what its port gives every ten seconds at most: a clip that broke off for so long before may have broken by that. */
const BROKE_MS = 12_000
/** How long a clip may wait for its first frame to be taken: one lost and sent again, or a clip before it still leaving the
 *  speaker. One the Pro has begun goes on for as long as the Pro waits for more (NEXT_MS): given up sooner, it sits there with
 *  half a clip, says nothing else and hears nobody. */
const STILL_MS = 2_000
/** An answer waits longer: they wait for it, and the light thinks for a minute. A computer that is busy with something else has no time for
 *  the port for seconds, and they heard nothing at all. */
const ANSWER_STILL_MS = 10_000
/** A Pro that holds no more than before is asked again this much later: its speaker still has the clip before. */
const AGAIN_MS = 100
/** Past a clip's own length, how long until its end is told: a chime goes first, and its last sound leaves the speaker. */
const PLAYED_MS = 5_000
/** How long the light thinks at most, as the Pro has it (`CHIEF_THINK_MS`): it ends the talk itself. */
const THINK_MS = 60_000
/** And how long for what waits, which Chief brings by itself. */
const LEAD_MS = 6_000
/** How long an open microphone waits for a first sound, as the Pro has it (`CHIEF_LISTEN_MS`). */
const LISTEN_MS = 20_000
/** A talk of which nothing is seen for this long is over, and the Pro's word on it was lost: with one on, Chief never begins. */
const TALK_STILL_MS = 90_000
/** The Pro tells a pause after this long without a word. */
const PAUSE_MS = 450
/** And so long without a word after one, as far as the recognizer has listened: it tells about once a second, now a little sooner and now a
 *  little later. */
const WORDLESS_MS = 900
/** Of a sound that is over for so long no word comes any more: the recognizer looks once a second, a quarter of one behind (voiceStream.ts), and at 97 in a hundred recordings 0.1 s later than in the
 *  middle of 202 (2027-01-01). */
const TOLD_MS = 1_350
/** Where the sound stands still it is not looked at more often. */
const LOOKS_MS = 20
/** The Pro tells of a sound a little after it began. */
const HEARD_MS = 200
/** A word was said so long before the Pro was told that it was made out, as the Pro counts too (`CHIEF_WORD_MS`). */
const WORD_MS = 500
/** What they say is over so long after their last sound, once it reads as all of it: no length of silence tells that, their words do (chief/brain/through.ts). On the light a
 *  second after a plain yes or no to a question. After anything else not before Chief has what comes next, as nothing is won by shutting the microphone sooner: never within
 *  [least], as a voice that begins 1.8 s after the last is heard a moment later, and no later than [most]. */
const PLAIN_MS = 1_050
const LIGHT = { least: 1_950, most: 3_000, unread: 2_550 }
/** Who has said much has more to say, and takes longer to find it: so much longer for each word beyond the first six. */
const BREATH = { from: 6, ms: 35, most: 1_450 }
/** As likely as not. Under it they are in the middle, and no clock cuts them off: it is read again as their silence grows (chief/brain/pause.ts), after so long each time. */
const EVEN = 0.5
const READ_AT_MS = [500, 1_500, 3_000, 5_000, 8_000, 12_000]
/** Where the next reading is so late the model went away, and after this silence it is over whatever was read. */
const READ_LATE_MS = 5_000
const MOST_MS = 14_000
/** What they said stood whole, and since then there were only farther voices: so long after it, or after the last of those that Chief itself told to be theirs, it is over, whatever
 *  is said on. Who goes on softly is heard out by that; and who talks beside them may be taken for them, so never longer than [STOOD_MOST_MS] in all. */
const STOOD_MS = 6_000, STOOD_MOST_MS = 15_000
/** And so long that is waited for, where it was asked for only when they had been silent for as long: in a room in which the Pro hears no pause. */
const READ_MS = 700
/** Whether a farther voice's words were theirs is waited for so long, and a word was begun so long before the look that shows it. */
const ASIDE_MS = 700
/** What may limit what they said before a pause begins so: softly said, and told of by nobody, it stays in and is doubted, as what is read back without it is not what they want. An "and" alone goes on with what was not whole yet (MORE): behind what stood whole it may begin anybody's sentence. */
const LIMITS = /^[^\p{L}]*(?:and )?(?:but|not|only|except|unless|nhưng|không|chỉ|trừ)(?![\p{L}\p{M}])/iu, MORE = /^[^\p{L}]*and(?![\p{L}\p{M}])/iu
const BEGUN_MS = 300
/** So few words behind theirs say nothing of who says them: "Shop.", "tomorrow". */
const FEW = 2
/** A hum or a cough behind theirs is nothing that could be lost. */
const HUMS = /^(?:[hm]+|u+[hm]+|[ao]+h+|e+[rhm]+|[^\p{L}\p{N}]+)+$/iu
/** A voice takes so long to be at its loudest, and the first letters of a word may be made out before: at most 180 ms in 320 answers and orders in seven made-up voices (2026-12-31). */
const RISES_MS = 200
/** People talk near a Pro for so long after it said so: it says it again with each greeting, every fifteen seconds, and that they are through may get lost. */
const NEAR_MS = 40_000
/** Half as loud, in dB: whoever is that much softer than they were in their last turn is somebody farther off, or they themselves in a low voice, which Chief tells. */
const FARTHER_DB = 6
/** Of so many of their last notes, and at that part of them from the softest on. */
const LOUDS = 4, MOSTLY = 0.7
/** Of a note in which somebody spoke for so long and no word was made out they hear so. */
const SPOKE_MS = 1_500
/** The Pro holds ten minutes of one: past this it is that which ended it. */
const FULL_MS = 590_000
/** So many notes wait for Chief's process, where it starts again: a person records none that fast. */
const NOTES_MOST = 20
/** So often a Pro that hears nobody is told to go on listening: it shuts its microphone about half a second after the last time. One that hears somebody does so after
 *  four seconds. */
const HOLD_MS = 250
const HEARS_HOLD_MS = 1_500
/** A green key waits so long for its clip at most, and is at rest again. */
const NEWS_MS = 10_000
/** On LIVE they lead: Chief begins nothing at a Pro that shows it and was touched, or spoken to, so lately. */
const LEAD_THEMSELVES_MS = 10 * 60_000
/** A whole sentence, as the recognizer writes it. */
const WHOLE = /[.?!…。？！]$/u
/** How long the next piece of a clip may take to come, as on the Pro. Chief makes a sentence in a second or two; when its
 *  model is slow it says "One moment, please." first, and the answer goes on in the same clip. */
const NEXT_MS = 25_000
/** A Pro whose cable went in the middle of a talk goes on with it when it is back within this. It is after four seconds, as its USB
 *  block resets it (#4851). */
const BACK_MS = 15_000
/** A tenth of a second of 16 kHz mono PCM16, with nothing in it. */
const SILENT_BYTES = 3_200
/** Of what the devices say by themselves, any number, and another each time: the Pro takes a clip whose number it has for that same
 *  one, and says nothing. */
const ownId = (): number => randomInt(1, 0x7fffffff)
/** From the sound this computer keeps (chiefKept.ts). */
/** They touch a Pro whose Chief is out: it may be back by then, and they may touch it again and again. */
const LOOK_MS = 1_000
const OUT_AGAIN_MS = 60_000
/** For so long the day of listening is taken to be used up where nobody said until when. */
const DEAF_MS = 10 * 60_000
/** The most decisions a Pro holds, and how many go in a frame, which takes 8 KB. */
const ROWS_MAX = 49
const ROWS_A_FRAME = 12
/** What a row holds of a topic or a name, in bytes. */
const ROW_BYTES = 48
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
  /** Whom the person's open microphone is for. An agent's note counts until its words are in and answered, as on the Pro. */
  talking(): 'chief' | 'agent' | undefined
  /** What they have said so far of a note to Chief, how far into its sound that reaches and how much of it it does not yet, and whether
   *  it can still change; `ChiefPro.listened` is told as there is more. None where the words come at its end alone. */
  words(): { text: string; behindMs: number; listenedMs: number; isFinal: boolean; unsure: string[]; /** Made out in the other language (voiceEars.ts). */ isOther?: boolean; /** The way to the recognizer and back, where it is a long one. */ farMs?: number } | undefined
  /** The end of that sound is as loud as up to [wordMs] in it, where their last word was. */
  speaks(wordMs: number): boolean
  /** Somebody about as near as they are was heard in it from [fromMs] to [toMs], or to its end, and not others in the room alone. */
  isNear(fromMs: number, toMs?: number): boolean
  /** And began then: the end of the word before is none of it. */
  isNearAnew(fromMs: number): boolean
  /** What was made out from [fromMs] to [toMs] follows their near voice in one breath, though it is softer. */
  isOneBreath(fromMs: number, toMs: number): boolean
  /** What was made out until [toMs], before their near voice, goes on into it in one breath. */
  runsIn(toMs: number): boolean
  /** How much of what sounds from [fromMs] to [toMs] is behind their last near voice there, from 0 to 1. [isPause]: and after a pause. */
  behindNear(fromMs: number, toMs: number): { share: number; isPause: boolean }
  /** For how many ms somebody may have spoken in it from [fromMs] to [toMs], or to its end, be it ever so low. */
  mayHaveSpoken(fromMs: number, toMs?: number): number
  /** How loud the voice in that sound is so far, in dB of full scale. */
  loud(): number | undefined
  /** Whether somebody speaks in that sound, whatever was made out of it. */
  hasSpeech(): boolean
  /** On LIVE its keys are voice notes (docs/live-talk.md). */
  lines?: boolean
  /** The agent's pane comes up on the computer, as they press its key. */
  focus(agentId: string): void
  /** This computer is locked, so the glass is dark. */
  asleep: boolean
  /** What its port gives is too little for a voice, as the Pro says itself. */
  isMute?: boolean
  /** It has just greeted, and whether an image is to go over to it is not known yet. */
  updates?: boolean
  /** Its microphone opens in a few seconds, after what it says now. */
  listens(): void
  /** The talk is over, or what was said after it: the cable is free for what waited. */
  over(): void
  /** What the person speaks, as they chose it on the Pro. */
  lang(): string
  log(line: string): void
}

export interface ChiefDeskDeps {
  /** The line to Chief's process (services/devicesListener.ts `chiefStream`): open for as long as it is there. */
  lines: { isOpen(): boolean; pro(state: ProState): void; tell(line: ChiefLine): boolean }
  /** How loud Chief speaks on each Pro, by a digest of its mac (chiefVolume.ts). */
  volumes: { of(pro: string): number; set(pro: string, level: number): void }
  /** Chief's voice, null when this computer has none: it has said why. */
  voice(): Promise<VoiceAccess | null>
  /** The person begins to talk to Chief, or asks what waits: words for an agent may follow in some seconds. */
  soon(): void
  /** They did something at a Pro here: touched it, or spoke to Chief or to an agent. */
  here(): void
  /** A talk is on at a Pro here, or no more. */
  talking(is: boolean): void
  /** Whether Chief may begin one here: they were last at this computer (chief/shared). */
  mayBegin(): boolean
  /** Starts Chief's process: once, with the first Pro, and again after `without`. */
  start(alone: boolean): { stop(): void; mode?(alone: boolean): void }
  /** Whether a round dial here shows him. */
  face: ChiefFace
  /** A Pro with Chief said hello. */
  connected(): void
  /** A round dial that can show him did, whether it does yet or not: his process runs for it. */
  asked(): void
  /** The last one here is gone. */
  left(): void
  /** Whether Chief is to be quiet, the same at every computer of the person's (chief/shared/share.ts): "be quiet" writes it. A computer that started or woke begins nothing either until it has heard the others
   *  (`mayBegin`): one may have been set quiet meanwhile. */
  quiet: { isQuiet(): boolean; told(until: string): void }
  /** What Harness had not told Chief as it ended, for the one that starts next. Taken once. */
  notes: { keep(notes: readonly Noted[]): void; take(): Noted[] }
  /** Lights this computer's display. It stays locked. */
  wakeDisplay(): void
  /** They touched a Pro while Chief is out: whether its voice is back is looked into at once. Resolves once that is known. */
  look(): Promise<void>
}

/** What they said to [note.to], by the clock on the wall. */
export interface Noted { note: { id: string; text: string; to: string; loud?: number; isLeft?: true }; endedAt: number }

/** Every Pro with Chief on this computer, and what Chief last showed on them. */
export class ChiefDesk {
  /** The one they touched last is the last, or the one that came last. */
  private readonly pros = new Set<ChiefPro>()
  private process: ReturnType<ChiefDeskDeps['start']> | undefined
  private alone = false
  /** How many hold Chief's process down (`without`). */
  private down = 0
  private stopped = false
  rows: readonly ChiefRow[] = []
  mode: Mode | undefined
  order: readonly string[] = []
  /** The agents with news for them, whose tiles are green. */
  green: readonly string[] = []
  /** What of Chief is out though its process is there, and since when. */
  private readonly outs = new Map<'voice' | 'model', number | undefined>()
  outSince: string | undefined
  /** That people talk near one here, as Chief was told it last. */
  private isNear = false
  /** The Pros in a room that is never quiet to their ears: the last sentence there ended by its words. */
  readonly loud = new Set<string>()
  /** The Pro whose cable went in the middle of a talk last, and when. */
  cutOff: { mac: string; at: number } | undefined

  private readonly ahead: Ahead

  constructor(readonly deps: ChiefDeskDeps) { this.ahead = new Ahead(() => deps.voice()) }

  /** Chief's voice, null when this computer has none. */
  async voice(): Promise<VoiceAccess | null> {
    const voice = await this.deps.voice()
    return voice && this.ahead.over(voice)
  }

  /** They paused: Chief may speak within seconds. */
  nears(): void { void this.deps.voice().then((voice) => voice?.opens?.()).catch(() => { /* It is asked for as it speaks, and told of then. */ }) }

  /** A Pro said hello. */
  connect(port: ChiefPort): ChiefPro {
    const pro = new ChiefPro(this, port)
    this.pros.add(pro)
    this.run()
    this.changed()
    if (!pro.isAwake || this.outSince !== undefined) this.tell({ localPro: true })
    this.deps.connected()
    return pro
  }

  /** A round dial that can show him says hello: whether it does. He comes up only with his process, which begins for it where somebody is signed in. */
  roundAsks(): boolean {
    if (this.deps.face.isSignedIn()) {
      this.run()
      this.deps.asked()
    }
    return this.deps.face.isShown()
  }

  /** Chief's process is there from now on: a Pro came, or one was here lately. */
  run(alone = false): void {
    this.alone = alone && !this.pros.size
    if (this.down || this.stopped) return
    if (this.process) this.process.mode?.(this.alone)
    else this.process = this.deps.start(this.alone)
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
      if (ran || this.pros.size) this.run(this.alone)
    }
  }

  /** No Pro on any of the person's computers for seven days (chief/shared/proTime.ts). */
  rest(): void {
    if (this.pros.size) return
    this.process?.stop()
    this.process = undefined
  }

  left(pro: ChiefPro): void {
    if (!this.pros.delete(pro)) return
    this.changed()
    if (!this.pros.size) this.deps.left()
  }

  stop(): void {
    this.stopped = true
    // Harness ends on purpose: each Pro is told at once, or a tap opens its microphone for nobody until it finds out by itself.
    for (const pro of [...this.pros]) { pro.gone(false); pro.close() }
    if (this.notes.length) this.deps.notes.keep(this.notes)
    this.process?.stop()
    this.process = undefined
  }

  // ── from Chief ────────────────────────────────────────────────────────────────────────────────────────────────

  list(rows: readonly ChiefRow[], mode?: Mode): void {
    this.mode = mode
    this.rows = rows.slice(0, ROWS_MAX).map((row) => ({ ...row, topic: cutToRow(row.topic), agent: cutToRow(row.agent) }))
    if (this.there) for (const pro of this.pros) void pro.list()
  }

  /** What waits, the one they talk about first: what they are likely to say. */
  get waits(): readonly ChiefRow[] {
    const about = [...this.pros].find((pro) => pro.about !== undefined)?.about
    return this.rows.toSorted((a, b) => Number(b.id === about) - Number(a.id === about))
  }

  keys(ids: readonly string[]): void {
    this.order = ids.slice(0, KEYS_MAX)
    if (this.there) for (const pro of this.pros) void pro.keys()
  }

  news(ids: readonly string[]): void {
    this.green = ids.slice(0, KEYS_MAX)
    if (this.there) for (const pro of this.pros) void pro.news()
  }

  /** The person's words went to an agent from a Pro: it is first at once, before Chief has read them there. */
  talked(agentId: string): void {
    if (this.order[0] !== agentId) this.keys([agentId, ...this.order.filter((id) => id !== agentId)])
  }

  /** Whether a Pro took the clip: the one it answers, else the one a talk is on at. Where Chief begins one it is on the Pro
   *  they touched last, and on no other. */
  say(clip: ChiefClip): boolean {
    const taken = this.place(clip)
    // "Be quiet": its answer is said in full, and then the rest goes quiet, here and at the other computers.
    if (clip.quiet !== undefined) {
      const until = clip.quiet
      void (taken && [...this.pros].find((pro) => pro.says === clip.id)?.saying || Promise.resolve()).then(() => this.deps.quiet.told(until))
    }
    return taken
  }

  private place(clip: ChiefClip): boolean {
    if (this.outSince !== undefined) return false
    const pros = [...this.pros], on = pros.find((pro) => pro.says === clip.id)
    if (on) return on.add(clip)
    // What was still to come of a clip that is over goes with it.
    if (clip.id === this.newest) return false
    this.newest = clip.id
    // The clip of a green key, and an answer, are for the Pro that asked for it.
    if (clip.answers !== undefined || clip.to !== undefined) return pros.some((pro) => pro.say(clip))
    const talking = pros.find((pro) => pro.talks)
    if (talking) return talking.say(clip)
    const at = this.deps.mayBegin() ? pros.findLast((pro) => pro.isAwake) : undefined
    return at !== undefined && !at.isTheirs && at.say(clip)
  }
  private newest: number | undefined

  /** As `say`; but of what Chief begins a talk with, once it sounds, or never will: taken alone it had counted as said, and the voice or the
   *  cable failed before anybody heard a word of it. */
  begin(clip: ChiefClip): boolean | Promise<boolean> {
    // A sentence of the devices' own is on: he begins right behind it. Refused for that, he came a minute later (2026-12-30).
    const aside = [...this.pros].map((pro) => pro.aside).find((over) => over !== undefined)
    if (aside) return aside.then(() => this.begin(clip))
    const isOn = [...this.pros].some((pro) => pro.talks)
    if (!this.say(clip)) return false
    return isOn || clip.answers !== undefined || clip.to !== undefined || [...this.pros].find((pro) => pro.says === clip.id)!.sounds
  }

  /** How loud Chief speaks on the Pro the person spoke to, or on each when they spoke to none. [level]: from the next clip
   *  on, and kept. None with no Pro. */
  volume(level?: number): number | undefined {
    const asked = [...this.pros].filter((pro) => pro.thinks), to = asked.length > 0 ? asked : [...this.pros]
    if (level !== undefined) for (const pro of to) pro.setVolume(level)
    return to[0] && (level ?? to[0].volume)
  }

  /** Chief may say [text] in a moment. None: what was made of the last is not said. */
  makes(text?: string): void {
    this.ahead.makes(this.outSince === undefined ? text : undefined)
  }

  /** What Chief knows of what `perhaps` [id] told. */
  through(id: string, read: ChiefRead): void {
    for (const pro of this.pros) pro.through(id, read)
  }

  /** Nothing is said to what was just said or touched. [renews]: it was for Chief. [answers]: the note it ends. */
  end(renews = false, answers?: string): void {
    for (const pro of this.pros) pro.end(renews, answers)
  }

  /** An agent took the person's words, for [decision] where they answered one. */
  sent(decision?: string): void {
    for (const pro of this.pros) pro.sent(decision)
  }

  /** They took the talk over at a Pro of another computer: it goes on there. */
  over(): void {
    for (const pro of this.pros) pro.leaves()
  }

  /** The notes that were over while Chief's process was not there: they wait for it, each with when it ended. */
  private readonly notes: Noted[] = []
  /** What they said to an agent, and when they had. Where Harness ends in that moment the next one takes it to that agent. */
  noted(note: Noted['note'], endedAt: number): void {
    if (!this.stopped && this.tell({ heard: { ...note, ms: Math.max(0, Date.now() - endedAt) } })) return
    this.notes.push({ note, endedAt })
    if (this.notes.length > NOTES_MOST) this.notes.shift()
  }

  /** Chief's process is there, for the first time or again: the light may be touched. */
  came(): void {
    // The stream brings the awake state itself. A sleeping Pro may have arrived before the stream was open.
    if (this.hasPro && (this.outSince !== undefined || ![...this.pros].some((pro) => pro.isAwake))) this.tell({ localPro: true })
    for (const { note, endedAt } of [...this.deps.notes.take(), ...this.notes.splice(0)]) this.noted(note, endedAt)
    if (this.outSince !== undefined) this.tell({ out: this.outSince })
    else for (const pro of this.pros) { pro.awaits(); void pro.ready() }
  }

  /** Chief's voice or its model is refused, or answers again. Without either it cannot answer them, so it is not there on any
   *  Pro: on 2026-12-29 one looked alive for hours, listened, thought and said nothing. */
  isOut(what: 'voice' | 'model', is: boolean, until?: number): void {
    // Of the voice nobody can tell a refusal from a service that is away (chiefVoice.ts), and what refuses the sign-in there refuses the model too.
    if (what === 'model') is ? this.deps.face.refused() : this.deps.face.came()
    if (is) this.outs.set(what, until)
    else this.outs.delete(what)
    const since = this.outSince
    if ((this.outs.size > 0) === (since !== undefined)) return
    if (since === undefined) {
      this.outSince = new Date().toISOString()
      this.tell({ out: this.outSince })
      // Why its model is out Chief has said itself.
      for (const pro of this.pros) pro.gone(what === 'voice')
    } else {
      this.outSince = undefined
      this.tell({ back: since })
      this.came()
    }
    this.changed()
  }

  /** Why it is not there: the day's allowance is used up, until the later of the two, or it is out of reach. */
  outSaid(tongue: 'en' | 'vi'): string {
    const untils = [...this.outs.values()].filter((until) => until !== undefined)
    return untils.length > 0 ? usedUpSaid(tongue, { until: Math.max(...untils) }) : OUT[tongue]
  }

  /** Their day of listening is used up, [until] then: no microphone opens for Chief, and what it has to say it says all the same. */
  private deaf: { until?: number; endsAt: number } | undefined
  /** They were told so. */
  isDeafTold = false
  deafens(until?: number): void {
    if (!this.isDeaf) this.isDeafTold = false
    this.deaf = { endsAt: until ?? Date.now() + DEAF_MS, ...(until !== undefined && { until }) }
  }
  /** Somebody listens again: it is another day, or their plan is. */
  hears(): void { this.deaf = undefined }
  get isDeaf(): boolean { return this.deaf !== undefined && Date.now() < this.deaf.endsAt }
  deafSaid(tongue: 'en' | 'vi'): string { return listenedOutSaid(tongue, this.deaf?.until) }

  /** They touched a Pro meanwhile: they wish to know. Whether it is out still, as far as a second tells: Chief's process looks after
   *  its model itself. */
  async looks(): Promise<boolean> {
    this.tell({ seen: true })
    const second = new Promise<void>((done) => { setTimeout(done, LOOK_MS).unref() })
    const voice = this.deps.look()
    await (this.outs.has('model') ? second : Promise.race([voice, second]))
    return this.outSince !== undefined
  }

  /** It went: nobody answers, so the light is dim until it is back. */
  went(): void {
    for (const pro of this.pros) pro.gone(false)
  }

  get there(): boolean { return this.deps.lines.isOpen() && this.outSince === undefined }
  get hasPro(): boolean { return this.pros.size > 0 }
  /** What they speak, as they chose it on the Pro that came last. */
  get lang(): string | undefined { return [...this.pros].at(-1)?.lang }

  // ── from the Pros ─────────────────────────────────────────────────────────────────────────────────────────────

  tell(line: ChiefLine): boolean {
    return this.deps.lines.tell(line)
  }

  /** They did something at that Pro. */
  here(pro: ChiefPro): void {
    if (this.pros.size > 1 && this.pros.delete(pro)) {
      this.pros.add(pro)
      this.changed()
    }
    this.deps.here()
  }

  /** A talk began at that Pro: one that is on at another goes on here. Or it is over. */
  talking(pro: ChiefPro, is: boolean): void {
    if (!is) this.ahead.makes()
    else for (const other of this.pros) if (other !== pro) other.leaves()
    this.deps.talking(is)
  }

  changed(): void {
    const awake = this.outSince === undefined ? [...this.pros].filter((pro) => pro.isAwake) : []
    // The record's, never a Pro's. It is the person's, so Chief
    // hears it with no Pro awake here too: asked or ended at another computer meanwhile, it holds here, and its end lifts it here.
    const isMute = !awake.length && this.outSince === undefined && [...this.pros].some((pro) => pro.isOnlyMute)
    const device = awake.at(-1)?.its
    this.deps.lines.pro({ pro: awake.length > 0, quiet: this.deps.quiet.isQuiet(), ...(isMute && { isMute }), ...(device && { device }) })
    this.near()
  }

  /** Whether people talk near any Pro that is awake here. Told again each time a Pro says so: a Chief who started since does not know it. */
  near(): void {
    const is = [...this.pros].some((pro) => pro.isAwake && pro.hasNear)
    if (is || this.isNear) this.tell({ voices: is })
    this.isNear = is
  }

  /** Whether Chief is to be quiet changed, here or at another computer. Quiet cuts what any Pro here says, in the middle of a word, and
   *  nothing is said of it. */
  quieted(): void {
    if (this.deps.quiet.isQuiet()) for (const pro of this.pros) pro.leaves('lost')
    this.changed()
  }

  /** Another app took the computer's microphone: the talk that is on is over, in the middle of a word. What they say now is for that app. */
  ends(): void {
    for (const pro of this.pros) { pro.leaves('lost'); pro.breaks() }
  }

  /** They asked for another loudness of [pro], here or at another computer, and it is kept. */
  volumeHeard(pro: string): void {
    if (this.there) for (const one of this.pros) if (one.its === pro) void one.tellVolume()
  }

}

/** A clip from the moment it is taken until one `said` line tells what came of it. */
interface Clip {
  id: number
  /** The agent whose key it is for, and the voice it has. */
  to?: string
  voice?: string
  /** It tells something by itself: nothing that they said is answered with it. */
  news?: true
  stop: AbortController
  /** The talk is over with it, as its last piece says. */
  ends: boolean
  /** Its last piece came. */
  isWhole: boolean
  /** The Pro speaks it already. */
  sounds?: true
  /** Whether it ever did, once that is known. */
  begun: Promise<boolean>
  begins(is: boolean): void
  /** The frame of it that is on its way goes again. */
  lost?(): void
  after?(): void
  /** The devices' own, and Chief is told of no such clip. `isAside`: that Chief is out, said to a touch, which begins no talk and is
   *  said while Chief is quiet too. Else one with no sound in it, whose end opens the microphone again. */
  own?: { isAside: boolean; /** Also over a microphone that is open, where nobody has spoken into it yet. */ isOver?: true; /** Why they are not heard. */ isWhy?: true }
  /** It is not said before `go`: the Pro heard a voice as it came, which may be the room's, and what that said is not known yet. */
  waits?: true
  /** So long it waits for the first word of the Pro on it. */
  still: number
  go(): void
  /** No more of it is made: it ends with what there is. */
  hush(): void
  /** Resolves once the Pro has said it, or never will. */
  over: Promise<void>
  /** A piece of it, for the voice. */
  add(text: string, isLast: boolean): void
  /** The Pro's word on its bytes, and on its end. */
  acked(held: number): void
  played(ok: boolean): void
  /** What came of it, told once, and before anything that follows from it. */
  told(ok: boolean): void
}

/** One talk of the two, from its start until Chief is told that it is over. `about`: the decision it came to last. `isLed`: Chief was
 *  told that they began it and said nothing. */
/** Words [from] to [to] of a recording. [isTheirs]: once that is known. [timer]: Chief was asked. */
/** How many of [words], from the last, were said in the last [share] of them: as many letters take as long. A sentence that ends within a word of there is where the next one began ([isNew]). */
function lastOf(words: string[], share: number): { count: number; isNew: boolean } {
  const all = words.reduce((sum, word) => sum + lettersOf(word), 0)
  let letters = 0, n = 0
  for (const word of words.toReversed()) {
    if (letters + lettersOf(word) / 2 > all * share) break
    letters += lettersOf(word)
    n++
  }
  const near = [n, n - 1, n + 1].find((count) => count > 0 && WHOLE.test(words[words.length - count - 1] ?? ''))
  return { count: near ?? n, isNew: near !== undefined }
}

interface Aside { n: number; /** It may limit what they had said before the pause (LIMITS), or only goes on with it (MORE). */ limits?: 'surely' | 'perhaps'; from: number; to: number; at: number; /** When the first of it was begun, at the latest. */ begunAt?: number; listenedMs: number; askedAt?: number; timer?: NodeJS.Timeout; isTheirs?: boolean; /** Chief told. */ isTold?: true; /** Theirs, behind what had stood whole without it. */ isLoose?: boolean; /** It is no word. */ isHum?: boolean; /** It follows theirs in one breath: it is theirs but where another voice shows. */ isNext?: boolean; /** Told at once with the end of theirs: it stays until Chief hears another in it, and nothing waits for that. */ isIn?: true; /** It came before they had begun, and is theirs where nobody tells. */ isBefore?: true; /** And theirs follows it in one breath: it never goes in silence. */ isRunIn?: true; /** A sentence ends there. */ isEnded?: boolean }

/** A note for an agent, from their press on its key. [letters]: so many are made out of it, [lookedMs]: so far into it. */
interface Note { to: string; at: number; letters: number; lookedMs: number; /** As [ChiefPro.newMs]. */ newMs: number; /** Its words up to the last of theirs, as they were followed. */ theirs?: string; isByTime?: boolean; /** It broke off. */ isCut?: true; /** Its agent has it: whatever is made out of it later goes nowhere. */ isSaid?: true }
interface Talk { /** Their twenty seconds run from here: the touch it began with, their last word that was for it, the end of the last clip. */ freshAt: number; began: 'they' | 'Chief'; at: number; turns: number;
  /** How loud they were in their last turn that was for it. */ loud?: number; still?: NodeJS.Timeout; about?: string; isLed?: true; /** A letter was heard in it, whoever it was from: nothing that waits is brought over that. */ hasLetters?: true; /** Its microphone was open. */ hasRecorded?: true }

export class ChiefPro {
  asleep: boolean
  /** An image goes over to it, or may: it shows that alone and starts again, so what Chief began now nobody would hear. */
  private isUpdating: boolean
  /** People talk near it, until then. */
  private nearEnd: NodeJS.Timeout | undefined
  /** The screen it shows, as it says itself, and when they last touched it or spoke to it. */
  private screen: 'light' | 'live' | 'decisions' | undefined
  private touchedAt = -Infinity
  /** Its light is out, as it was told. */
  private isGone = false
  /** What they said is not heard, and why: they are told once nothing else is said. */
  private owes: 'limit' | 'away' | undefined
  private outSaidAt = -Infinity
  /** The Pro's light thinks: since a recording to Chief was over, or they touched a row. It takes nothing but an answer then, and none at
   *  any other time. */
  private lightThinks = false
  /** What was said in the recording that is over is not known yet. */
  private isUnknown = false
  /** What it thinks about, once that is known: a note, by its id, or a touch (none). */
  private thinking: { note?: string; timer: NodeJS.Timeout } | undefined
  private clip: Clip | undefined
  /** One the Pro had begun as Chief let go of it: it ends there before another begins. */
  private ending: Clip | undefined
  private talk: Talk | undefined
  /** The Pro's own ear heard a voice in the recording under way. It says so with its end; one from before 0.1.6414 only tells
   *  a pause after a voice. */
  hasVoice = false
  /** Only an answer opens the microphone again, as they sent what they said with a tap, or their time was over (`last`): told that nothing was said to it,
   *  the Pro ends the talk. So that waits until it is known. */
  private isShut = false
  /** The note that is answered though the light does not think about it: its words came once the microphone was open again, or its answer comes after
   *  that to what was said before it. */
  private late: string | undefined
  /** Since when they pause in a note to Chief, and what it was told they had said by then. */
  private paused: number | undefined
  private perhaps: { id: string; text: string; isFinal: boolean; /** The recognizer has heard up to their pause, and made out just that. */ isHeard?: boolean; unsure: string[]; loud?: number; /** When they had stopped, and when Chief was told; what it knows of it, how
   *  often it was read and at which silence last. */ since: number; at: number; known: ChiefRead; /** When the last of that came, when Chief had what comes next, and when the Pro was told that it is over. */ knownAt?: number; readyAt?: number; toldAt?: number; reads: number; silentMs?: number } | undefined
  /** Chief was told that the person speaks to it. */
  private speaking = false
  /** The note that they record for an agent, and the green key whose clip they wait for. */
  private note: Note | undefined
  private wants: { to: string; timer: NodeJS.Timeout } | undefined
  /** What [ended] said of the last recording, and the id it was told by. */
  private told?: { id: string; text: string; /** Its last words are still being made out. */ mayChange?: true }
  /** The number of the recording under way. */
  private recording = 0
  /** The Pro shut it by itself. */
  private isByItself = false
  /** So many letters of the recording under way the Pro was told were made out. */
  private madeOut = 0
  /** Words that were made out while nobody as near as they are was heard, by where they stand: others in the room, or they themselves, more softly. Chief is asked, one at a time;
   *  until it is known they are not in what they said. */
  private asides: Aside[] = []
  /** So many of the words are known by the last look, and so far it had listened. */
  private counted = 0
  /** Those words are in the other language of the two that are listened for. */
  private isOther = false
  private lookedMs = 0
  /** The Pro's ear had no pause in the recording before this one. */
  private wasLoud = false
  /** How far it had listened at the last new word: one is told some time after it was said, and a near voice since then may be the next. */
  private newMs = 0
  /** The looks at it until their voice was in it for sure: how many words there were, and how far into the sound. */
  private looks: Array<{ to: number; listenedMs: number }> = []
  /** How far the recognizer had listened as the last new word of it came, when that was recorded, and when the Pro was told of the word. */
  private wordAtMs = 0
  private wordAt = 0
  private heardAt = 0
  /** When the Pro was last told to go on listening, since that word or their last pause. */
  private heldAt: number | undefined
  /** When they had stopped in the recording before. */
  private saidAt = 0
  private saidLoud: number | undefined
  /** A recording in which nobody came near: they said it themselves all the same, more softly, as far as Chief can tell. */
  private isSoft = false
  private softly: NodeJS.Timeout | undefined
  /** When its ear heard a voice again after a pause, and where in the sound that is. */
  private back: { at: number; ms: number } | undefined
  /** When they had stopped behind what read as all of it, and no near voice has said a word since. */
  private stoodAt: number | undefined
  /** Their last word near the Pro, or farther off where Chief told that it was theirs. */
  private sureAt = 0
  private waiting: NodeJS.Timeout | undefined
  /** What they said is over, and by what that was known: their silence in the Pro's ear, or that no word came. */
  private isOverBy: 'ear' | 'words' | undefined
  /** Until when an open microphone may be one that has heard nothing yet. */
  private listens = 0
  private readonly touches: number[] = []
  private isMute: boolean
  /** The clip that ended before its end, where they touched nothing since. */
  private broke: { id: number; at: number } | undefined

  constructor(private readonly desk: ChiefDesk, private readonly port: ChiefPort) {
    this.asleep = port.asleep
    this.isUpdating = port.updates === true
    this.isMute = port.isMute === true
  }

  /** People talk near it. */
  get hasNear(): boolean { return this.nearEnd !== undefined }
  /** Chief may begin at it. */
  get isAwake(): boolean { return !this.asleep && !this.isUpdating && !this.isMute }
  get isOnlyMute(): boolean { return this.isMute && !this.asleep && !this.isUpdating }
  get thinks(): boolean { return this.thinking !== undefined }
  /** A talk is on at it. */
  get talks(): boolean { return this.talk !== undefined }
  /** They run their agents themselves there, and Chief begins nothing. */
  get isTheirs(): boolean { return this.screen === 'live' && Date.now() - this.touchedAt < LEAD_THEMSELVES_MS }
  /** It has the cable to itself: in a talk, and while anything is said. */
  get hasCable(): boolean { return this.talks || this.clip !== undefined || this.note !== undefined }
  get about(): string | undefined { return this.talk?.about }
  /** The clip it says, by its id, and whether that is heard. */
  get says(): number | undefined { return this.clip?.id }
  /** Until the one sentence of its own is over that it says now, as a touch gets it while Chief is out. */
  get aside(): Promise<void> | undefined { return this.clip?.own?.isAside ? this.clip.over : undefined }
  get sounds(): Promise<boolean> { return this.clip!.begun }
  /** Until what it says now is over. */
  get saying(): Promise<void> | undefined { return this.clip?.over }

  // ── what the Pro shows ────────────────────────────────────────────────────────────────────────────────────────

  /** After each welcome, and as Chief's process comes: a Pro whose session started again knows nothing. Never while Chief is not
   *  there: its light would take a touch that nobody answers. */
  async ready(): Promise<void> {
    if (!this.desk.there) return
    this.isGone = false
    // First, so that nothing is said before it.
    await this.tellVolume()
    await this.port.send({ t: 'chief.ready', overs: true, ...(this.port.lines && { lines: true }) })
    await this.list()
    await this.keys()
    await this.news()
    const { cutOff } = this.desk
    if (cutOff?.mac !== this.port.mac) return
    this.desk.cutOff = undefined
    if (performance.now() - cutOff.at > BACK_MS) return
    // They are in a talk: an image waits for its end.
    this.updates(false)
    this.say({ id: ownId(), text: '' }, { isAside: false })
  }

  /** They may tap it next: Chief was not there yet as this Pro was plugged in. */
  awaits(): void { this.port.listens() }

  updates(is: boolean): void {
    if (this.isUpdating === is) return
    this.isUpdating = is
    this.desk.changed()
  }

  /** It greets a session that knows nothing of it, though it may be in a talk still: with the Harness from before this one, and nobody
   *  answers it there. Nor does it know yet when Chief is not there. */
  greeted(): void { void this.port.send({ t: this.desk.there ? 'chief.over' : 'chief.gone' }) }

  /** Chief's process went: what it was saying or was asked is over. */
  gone(says: boolean): void {
    if (says && this.clip?.sounds) {
      // As far as it was made it is said, and then why no more comes: a next piece of it is refused from here on.
      this.clip.after = () => { if (this.desk.outSince !== undefined) this.gone(true) }
      this.add({ id: this.clip.id, text: '' })
      return
    }
    const isTalking = this.talk !== undefined, { lightThinks } = this
    this.over('lost')
    // The Pro was told of none of it yet. Its light goes once it was said, or could not be.
    this.lightThinks = lightThinks
    if (!says || !isTalking || !this.saysOut()) this.leavesLight()
  }

  private leavesLight(): void {
    // Its microphone may have opened before it knew: a talk that began with that is over too.
    this.over('lost')
    this.isGone = true
    this.lightThinks = false
    void this.port.send({ t: 'chief.gone' })
  }

  private saysOut(): boolean {
    const says = this.say({ id: ownId(), text: this.desk.outSaid(this.port.lang() === 'vi' ? 'vi' : 'en'), ends: true }, { isAside: true })
    if (says) this.outSaidAt = performance.now()
    return says
  }

  /** What they say is not made out, as their day of listening is used up, [until] then, or as nobody who could is in reach: they hear why, and the talk is over. On
   *  2026-12-31 it had only been still, with its microphone open. [isAhead]: it shows as the stream opens: what they have begun to say is let go on to its end. */
  notHeard(why: 'limit' | 'away', { until, isAhead = false }: { until?: number; isAhead?: boolean } = {}): void {
    if (why === 'limit') this.desk.deafens(until)
    // They hear it now.
    if (this.clip?.own?.isWhy || (isAhead && !this.talk)) return
    this.owes = why
    if (isAhead) this.tellsWhy()
  }

  /** That, unless something is said or thought about still: it comes behind it. Whether it is said now. */
  tellsWhy(): boolean {
    const { owes, lightThinks } = this, talking = this.port.talking(), isOver = talking === 'chief' && !this.port.hasSpeech() && !this.port.words()?.text
    if (!owes || this.clip || this.thinking?.note !== undefined || (talking !== undefined && !isOver) || this.desk.outSince !== undefined) return false
    this.port.log(`chief: not heard · ${owes}`)
    this.over('lost')
    // The Pro was told of none of it: the clip ends the talk there.
    this.lightThinks = lightThinks
    const tongue = this.port.lang() === 'vi' ? 'vi' : 'en', says = this.say({ id: ownId(), text: owes === 'limit' ? this.desk.deafSaid(tongue) : AWAY.deaf[tongue], ends: true }, { isAside: true, isWhy: true, ...(isOver && { isOver }) })
    if (says && owes === 'limit') this.desk.isDeafTold = true
    return says
  }

  get lang(): string { return this.port.lang() }
  get its(): string { return digestOf(this.port.mac) }
  get volume(): number { return this.desk.deps.volumes.of(this.its) }

  setVolume(level: number): void {
    this.desk.deps.volumes.set(this.its, level)
  }

  /** Before each `chief.ready`, as a Pro forgets it when it starts again, and never before a clip: one that turned itself down
   *  as its supply fell stays so until it is told again. */
  tellVolume(): Promise<boolean> {
    return this.port.send({ t: 'chief.control', op: 'volume', volume: percentOf(this.volume) })
  }

  async list(): Promise<void> {
    const { rows, mode } = this.desk
    for (let at = 0; at === 0 || at < rows.length; at += ROWS_A_FRAME) {
      // Newer rows are on their way: half of these would be drawn for nothing.
      if (this.desk.rows !== rows) return
      // What it shows of each, and no more: the options are for hearing alone.
      const items = rows.slice(at, at + ROWS_A_FRAME).map(({ id, topic, agent, icon, engine, since, urgent, pick }) => ({ id, topic, ...(icon && { icon }), ...(engine && { engine }), ...(since && { since }), ...(pick && { pick }), ...(urgent ? { agent: `${urgent} · ${cutToRow(agent, ROW_BYTES - Buffer.byteLength(`${urgent} · `))}`, urgent: true } : { agent }) }))
      await this.port.send({ t: 'chief.list', total: rows.length, at, items, ...(mode && { mode }) })
    }
  }

  keys(): Promise<boolean> {
    return this.port.send({ t: 'chief.keys', ids: this.desk.order })
  }

  async news(): Promise<void> {
    if (this.port.lines) await this.port.send({ t: 'chief.news', ids: this.desk.green })
  }

  /** An agent took their words: the light says so. On LIVE nothing does. */
  sent(decision?: string): void {
    if (this.port.lines && this.screen === 'live') return
    void this.port.send({ t: 'chief.sent', ...(decision !== undefined && { id: decision }) })
  }

  // ── the talk ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** One of the two began it, or it goes on. */
  private goes(began: Talk['began']): Talk {
    const isNew = !this.talk, talk = this.talk ??= { began, at: performance.now(), freshAt: performance.now(), turns: 0 }
    clearTimeout(talk.still)
    talk.still = setTimeout(() => {
      if (this.clip || this.thinking || this.port.talking()) this.goes(began)
      else this.over('lost')
    }, TALK_STILL_MS).unref()
    if (isNew) {
      this.updates(false)
      this.desk.talking(this, true)
    }
    return talk
  }

  /** Nobody as near as they were has said a word in this recording: the Pro is told of none. */
  private get isFarther(): boolean {
    const theirs = this.talk?.loud, loud = this.port.loud()
    return !this.isSoft && theirs !== undefined && loud !== undefined && loud < theirs - FARTHER_DB
  }

  /** Their twenty seconds are over: the voice in this recording alone holds the talk. */
  private get isLate(): boolean { return this.talk !== undefined && !this.clip && performance.now() >= this.talk.freshAt + LISTEN_MS }

  /** It goes on at another Pro. */
  leaves(by: 'elsewhere' | 'lost' | 'silence' = 'elsewhere'): void {
    if (!this.talk) return
    void this.port.send({ t: 'chief.over' })
    this.over(by)
  }

  /** Nobody says or thinks anything more. Of a talk Chief is told once. */
  private over(by: 'silence' | 'tap' | 'end' | 'lost' | 'elsewhere'): void {
    clearTimeout(this.waiting)
    // The clip of a key that they left for another they have heard as far as they wanted.
    if (by === 'tap' && this.clip?.to !== undefined && this.clip.sounds) this.clip.played(false)
    this.cut()
    this.ending?.stop.abort()
    this.settle()
    this.unwants()
    this.isUnknown = false
    this.owes = undefined
    this.listens = 0
    const { talk } = this
    if (!talk) return
    this.talk = undefined
    clearTimeout(talk.still)
    this.port.log(`chief: talk over · ${talk.began} began · ${talk.turns} turns · ${by} · ${Math.round((performance.now() - talk.at) / 1_000)}s`)
    this.desk.tell({ over: by })
    this.desk.talking(this, false)
    this.port.over()
  }

  // ── what the person does ──────────────────────────────────────────────────────────────────────────────────────

  /** What its port gives is enough for a voice, or is not: said into that, his words had counted as heard, and the microphone opened behind each. */
  mute(is: boolean): void {
    if (this.isMute === is) return
    this.isMute = is
    this.port.log(is ? 'chief: the port gives too little for a voice, and nothing is said until it does' : 'chief: the port gives enough for a voice again')
    if (is) this.fails()
    this.desk.changed()
  }
  /** The last clip did not end by a hand of theirs: he is told, so that he says what they did not hear once there is a voice. */
  private fails(isSilent?: true): boolean {
    const { broke } = this
    this.broke = undefined
    if (!broke || performance.now() - broke.at > BROKE_MS) return false
    this.desk.tell({ failed: { id: broke.id, ...(isSilent && { isSilent }) } })
    return true
  }

  /** This computer was locked, or unlocked. Locked, the Pro forgets what it thought about and said. */
  sleep(asleep: boolean): void {
    if (this.asleep === asleep) return
    this.asleep = asleep
    if (asleep) this.over('lost')
    this.desk.changed()
  }

  /** Its port closed, or it is no Pro with Chief any more. */
  close(): void {
    clearTimeout(this.nearEnd)
    this.dropped()
    // Not while its microphone is still to open again: the talk was not taken up yet, and a Pro that goes at each start would be at it for good.
    if (this.talk && this.clip?.own?.isAside !== false) this.desk.cutOff = { mac: this.port.mac, at: performance.now() }
    this.speaks(false)
    this.over('lost')
    this.desk.left(this)
  }

  /** The microphone opened, for Chief or for an agent. */
  here(): void {
    // By the clock on the wall: the other stands still while the computer sleeps.
    this.touchedAt = Date.now()
    this.desk.here(this)
  }

  /** An agent took a note of a Pro with an older image, which goes there by itself: what comes of it is told as of any. */
  noted(to: string, text: string): void {
    if (!this.port.lines) this.desk.tell({ note: { to, text } })
  }

  /** They pressed the key of [to], and record a note for it (docs/live-talk.md). Whatever they were at is over with that. */
  private records(to: string): void {
    this.over('tap')
    this.note = { to, at: performance.now(), letters: 0, lookedMs: 0, newMs: 0 }
    this.port.focus(to)
    this.desk.tell({ touch: 'talk', to })
  }

  /** Another app took the computer's microphone: what they say from here on is for that one, and the Pro ends the note as one that nobody ended. */
  breaks(): void {
    if (!this.note || this.note.isCut) return
    this.note.isCut = true
    void this.port.send({ t: 'chief.over' })
  }

  /** There may be more words of a note. Nothing that is read of them ends it: the Pro is told of each that is as near as theirs, as their twenty seconds begin anew by it. */
  private notes(note: Note, { text, listenedMs }: { text: string; listenedMs: number }): void {
    const letters = lettersOf(text)
    if (letters > note.letters && (this.port.isNear(note.lookedMs - BEGUN_MS) || this.port.isNearAnew(note.newMs)) && !this.isFar(this.port.loud())) {
      note.theirs = text
      void this.port.send({ t: 'chief.heard' })
    }
    if (letters > note.letters) note.newMs = listenedMs
    note.letters = Math.max(note.letters, letters)
    note.lookedMs = listenedMs
  }
  /** How loud they were in the last notes that they ended themselves. Mostly so loud is the louder part of them (as chief/brain/toWhom.ts `nearer` has it): after one soft "Yes."
   *  a colleague far off was near, and after one shout they themselves would be far. */
  private louds: number[] = []
  private isFar(loud: number | undefined): boolean {
    const theirs = this.louds.toSorted((a, b) => a - b)[Math.floor(this.louds.length * MOSTLY)]
    return theirs !== undefined && loud !== undefined && loud < theirs - FARTHER_DB
  }

  /** The microphone opened for Chief, or for the agent whose key they pressed: what would slow an answer gives way from here on. */
  begun(to?: string): void {
    this.desk.deps.soon()
    if (to !== undefined) return this.records(to)
    this.note = undefined
    // With its word before it, but for one that was lost.
    if (!this.talk && !this.clip?.own?.isWhy) this.touched({ t: 'chief.control', op: 'talk' })
    // A touch opens the microphone too, and was answered with why nobody listens: that is no talk.
    if (!this.clip?.own?.isWhy) this.goes('they').hasRecorded = true
    this.recording++
    this.isByItself = false
    this.wordAtMs = 0
    this.paused = this.back = this.heldAt = this.isOverBy = this.stoodAt = undefined
    this.aheadMs = -Infinity
    this.drops()
    this.isShut = false
    this.hasVoice = false
    this.isOther = false
    this.wasLoud = this.desk.loud.has(this.port.mac)
    this.unlooked()
    clearTimeout(this.softly)
    this.isSoft = false
    this.lightThinks = false
    this.isUnknown = false
    this.speaks(true)
  }

  /** Nothing of its words is known. */
  private unlooked(): void {
    this.madeOut = this.counted = this.lookedMs = this.newMs = 0
    for (const { timer } of this.asides) clearTimeout(timer)
    this.asides = []
    this.looks = []
  }

  /** The recording is over. [hasVoice]: whether the Pro's own ear heard a voice in it, where it says so. [isByTime]: a note that nobody ended. */
  recorded(hasVoice?: boolean, isByTime = false): void {
    if (this.note) {
      Object.assign(this.note, { isByTime, ...(isByTime && performance.now() - this.note.at >= FULL_MS && { isCut: true }) })
      this.note = undefined
      this.desk.tell({ recorded: true })
      if (!this.hasCable) this.port.over()
      return
    }
    this.saidAt = this.stopped
    this.saidLoud = this.port.loud()
    clearTimeout(this.softly)
    if (hasVoice !== undefined) this.hasVoice = hasVoice
    this.lightThinks = this.isUnknown = true
    this.waited(this.isShut && !this.isByItself ? 'they tapped' : 'over')
    // The Pro heard for itself that they were done.
    if (this.madeOut && this.isOverBy !== 'words' && !this.isShut) this.desk.loud.delete(this.port.mac)
  }

  /** An office has a voice in every recording. No word of the last has shown for a while, though one is still looked for: what waited for
   *  that is said. */
  unheard(): void {
    this.isUnknown = false
    if (this.clip?.waits) this.clip.go()
  }

  /** What it recorded was taken back, or lost. [isTheirs]: they threw it away. Of a note that broke off otherwise goes what was made out until then. */
  dropped(isTheirs = false): void {
    const { note } = this, text = note && !isTheirs ? this.port.words()?.text : undefined
    this.note = undefined
    if (note) this.desk.tell({ recorded: true })
    if (note && text) this.noteSaid(Object.assign(note, { isByTime: true, isCut: true }), text, { ms: 0, loud: this.port.loud(), spokenMs: 0, isHeard: true })
    this.paused = undefined
    this.drops()
    this.speaks(false)
    this.unheard()
    this.tellsWhy()
  }

  /** There may be more words of the note under way. The Pro is told each time there are, as its own ear misses a low voice and
   *  ends the recording a pause after the last it knows of. In a pause Chief is told of them once they are all there, and what it began on them stands
   *  until there is another; so it is once there was none for a second, as in a loud room that ear hears a voice all the time. */
  listened(): void {
    const all = this.port.words()
    if (!all?.text) return
    if (this.note) return this.notes(this.note, all)
    if (this.talk) this.talk.hasLetters = true
    // Where a word stood in the one language says nothing of the other.
    if (this.isOther !== !!all.isOther) this.unlooked()
    this.isOther = !!all.isOther
    // Letters, as not every script has words apart; a mark or a capital that comes later is no more of them.
    const letters = lettersOf(all.text), count = wordsOf(all.text).length, isNew = letters > this.madeOut
    const since = Math.min(this.newMs, this.lookedMs - BEGUN_MS), isFar = isNew && this.madeOut > 0 && !this.port.isNear(this.lookedMs - BEGUN_MS) && !this.port.isNearAnew(this.newMs)
    if (isNew) this.madeOut = letters
    if (isNew && !isFar) this.stands(undefined)
    if (isFar && count > this.counted) this.farther(count, all, this.port.isOneBreath(since, all.listenedMs))
    else if (isNew) {
      const { share, isPause } = this.port.behindNear(since, all.listenedMs), behind = lastOf(wordsOf(all.text).slice(this.counted), share)
      // In one breath, and no new sentence: their own voice that drops.
      const upTo = count - (isPause || (behind.isNew && behind.count > FEW) ? behind.count : 0)
      this.begins(upTo, all)
      if (upTo < count) {
        this.counted = Math.max(this.counted, upTo)
        this.farther(count, all, !isPause, !isPause)
      }
    }
    // The recognizer closes a sentence when it likes: the mark may come behind their own words.
    const front = this.asides.find(({ isRunIn }) => isRunIn)
    if (front) front.isEnded ||= wordsOf(all.text).slice(0, -1).slice(Math.max(0, front.to - 1), front.to + FEW).some((word) => WHOLE.test(word))
    this.counted = Math.max(this.counted, count)
    this.lookedMs = all.listenedMs
    if (isNew) this.newMs = all.listenedMs
    const words = { ...all, text: this.theirs()(all.text) }
    // Other words in the place of those that Chief was told of, and no more letters than they had: "Yes.", where a stray word had stood.
    const isPutRight = !isNew && this.perhaps !== undefined && words.text !== '' && !isSame(words.text, this.perhaps.text)
    if (isPutRight) {
      this.madeOut = letters
      if (!this.asides.length) this.counted = count
      // Read anew, in the silence that there is. Behind a sound they are words just said, as below.
      if (!this.heardSounds.length) this.perhaps = undefined
    }
    if ((isNew && !isFar) || (isPutRight && this.perhaps)) {
      this.heardAt = performance.now()
      this.wordAt = this.sureAt = this.heardAt - words.behindMs
      this.wentOn(words.listenedMs)
    // Where the Pro hears a voice all the time no pause tells: a second without a word is one to think in, and whether it is over is seen later (`waits`).
    } else if (this.isLate || this.isFarther ? this.isWordless(words) : words.listenedMs - this.wordAtMs >= WORDLESS_MS) this.guess(words)
    // Where no pause tells when they may be done, or a voice without one holds a talk whose time is over, a whole sentence does, and that the recognizer has closed it.
    if ((this.desk.loud.has(this.port.mac) || this.isLate || this.isFarther) && (words.isFinal || WHOLE.test(words.text))) this.guess(words)
    // The pause itself has none: the last word is before it. What the recognizer has closed is told too, though there may be a word on its way:
    // whether it reads as all of it is asked, and none is sure. "Yes" may go on "but not Europe".
    const isAllThere = this.paused !== undefined && words.behindMs <= PAUSE_MS + performance.now() - this.paused
    if (isAllThere || (this.paused !== undefined && (words.isFinal || isPutRight))) this.guess(words)
    if (this.perhaps) {
      this.perhaps.isHeard = isAllThere && isSame(words.text, this.perhaps.text)
      this.perhaps.isFinal = this.perhaps.isHeard && words.isFinal
    }
    // The near voice has stopped, whatever else is heard: what they had said by then is told first.
    if (this.asides.some(({ isTheirs, isBefore, isIn }) => isTheirs === undefined && !isBefore && !isIn)) this.guess(words)
    this.asks()
    this.waits()
  }

  /** A word of theirs. [isAside]: it was too soft for the Pro's own ear, which such a frame alone tells of it. */
  private wentOn(listenedMs: number, isAside = false): void {
    this.wordAtMs = listenedMs
    if (!this.isFarther) void this.port.send({ t: 'chief.heard', ...(isAside && { hold: true }) })
    this.waited('went on')
    if (this.drops()) this.desk.tell({ speaking: true })
    this.back = this.heldAt = this.isOverBy = undefined
  }

  /** The words up to [to] have a near voice in them. How near theirs is shows only once they speak: what was made out before that was a colleague's, or they began softly. */
  private begins(to: number, { text, listenedMs }: { text: string; listenedMs: number }): void {
    if (this.asides.some(({ isBefore }) => isBefore)) return
    const isFar = (look: { listenedMs: number }) => !this.port.isNear(0, look.listenedMs + RISES_MS)
    const before = this.looks[0] && isFar(this.looks[0]) ? this.looks.findLast(isFar) : undefined
    if (!before) return void this.looks.push({ to, listenedMs })
    // "You can talk" had been left out, and Chief heard "again." (2027-01-02): what runs into their near voice in one breath is theirs until Chief hears another in it, and nothing waits for that.
    const isRunIn = this.port.runsIn(before.listenedMs), { to: upTo } = before
    this.asides.unshift({ n: ownId(), from: 0, to: upTo, at: performance.now(), listenedMs: before.listenedMs, isBefore: true, ...(isRunIn && { isRunIn }), ...(isRunIn && !this.hearsOthers && { isIn: true as const }), isHum: HUMS.test(wordsOf(text).slice(0, upTo).join(' ').normalize('NFC')) })
  }

  /** The words up to [to] came while only farther voices were heard. */
  private farther(to: number, { text, listenedMs, behindMs }: { text: string; listenedMs: number; behindMs: number }, isNext: boolean, isIn = false): void {
    const last = this.asides.at(-1), at = performance.now(), words = wordsOf(text).slice(this.counted, to).join(' ').normalize('NFC'), isHum = HUMS.test(words)
    const limits = isNext ? undefined : LIMITS.test(words) ? 'surely' : MORE.test(words) ? 'perhaps' : undefined
    if (last && last.askedAt === undefined && last.to === this.counted && last.isNext === isNext && !last.isIn && !isIn) Object.assign(last, { to, at, listenedMs, isHum: last.isHum && isHum })
    else this.asides.push({ n: ownId(), from: this.counted, to, at, begunAt: at - behindMs - BEGUN_MS, listenedMs, isNext, ...(isIn && { isIn }), ...(limits && { limits }), isHum })
  }

  /** Chief is asked of the first that it does not know, behind words that it was told of. */
  private asks(): void {
    const aside = this.asides.find(({ isTheirs }) => isTheirs === undefined), text = this.port.words()?.text
    if (!aside || aside.askedAt !== undefined || !this.perhaps || !text || this.isOverBy || this.isShut) return
    aside.askedAt = performance.now()
    const { id, known } = this.perhaps
    aside.timer = setTimeout(() => this.settles(aside, aside.isBefore === true || aside.isIn === true || (aside.isNext === true && this.stoodAt === undefined && isMiddle(known)) || this.isLikely(aside)), ASIDE_MS).unref()
    this.desk.tell({ aside: { id, n: aside.n, text: wordsOf(text).slice(aside.from, aside.to).join(' '), ...(aside.isBefore && { isBefore: true as const }) } })
  }

  private settles(aside: Aside, isTheirs: boolean): void {
    if (aside.isTheirs !== undefined || !this.asides.includes(aside)) return
    clearTimeout(aside.timer)
    aside.isTheirs = isTheirs
    if (this.port.talking() !== 'chief' || this.isOverBy) return
    if (isTheirs && aside.isIn) return this.waits()
    if (isTheirs && aside.isBefore) {
      // It is in front of what Chief was told, and they are waited for no longer by that.
      if (this.drops()) this.desk.tell({ speaking: true })
    } else if (isTheirs) {
      aside.isLoose = this.stoodAt !== undefined
      this.heardAt = aside.at
      this.wordAt = aside.at
      if (aside.isTold) this.sureAt = Math.max(this.sureAt, aside.at)
      this.wentOn(aside.listenedMs, true)
    }
    // Over by now, or the next of them is asked for.
    this.waits()
    this.listened()
  }

  /** Somebody else was known to speak in this room as they began: what is not theirs is no surprise. */
  private get hearsOthers(): boolean { return this.wasLoud || this.asides.some(({ isTold, isTheirs, isNext, isRunIn, isHum }) => isTold && !isTheirs && !isNext && !isRunIn && !isHum) }

  /** All that is taken for theirs by now reads as all of it, or goes on near the Pro. */
  private stands(at: number | undefined): void {
    this.stoodAt = at
    for (const aside of this.asides) aside.isLoose = false
  }

  /** It was taken for theirs behind what stood whole, and made a half of it: that is how somebody else's words read. */
  private isLeftOver({ isLoose }: Aside): boolean { const { chance } = this.perhaps?.known ?? {}; return isLoose === true && chance !== undefined && chance < EVEN }

  /** What followed theirs in one breath is theirs too, whoever tells nothing of it. Of all that did, not of each word, as a voice is told of word by word: once Chief
   *  takes one of them for another's, it is so only while they are few. */
  private isLikely({ isNext, isHum }: Aside): boolean {
    const all = this.asides.filter((one) => one.isNext && !one.isHum)
    return isNext === true && !isHum && !this.hearsOthers && (!all.some(({ isTold, isTheirs }) => isTold && !isTheirs) || all.reduce((sum, { from, to }) => sum + to - from, 0) <= FEW)
  }

  /** What they said before the pause was not whole. */
  private get isInMiddle(): boolean { return this.stoodAt === undefined && this.perhaps !== undefined && isMiddle(this.perhaps.known) }

  /** With what goes on in one breath behind it: the recognizer tells it word by word. */
  private mayLimit({ isTold, limits, isNext, from }: Aside): boolean {
    const before = isNext ? this.asides.find(({ to }) => to === from) : undefined
    return !isTold && (limits === 'surely' || (limits === 'perhaps' && this.isInMiddle) || (before !== undefined && this.mayLimit(before)))
  }

  /** Nobody could tell whether what followed theirs, or a whole sentence that ran into it, was theirs too, or it was left out right behind them; or it stood whole without that, and has not been read as whole with it. */
  private get isDoubt(): boolean { return this.asides.some((aside) => aside.isLoose || this.mayLimit(aside)) || !this.hearsOthers && this.asides.some(({ isBefore, isRunIn, isHum, isIn, isTold, isTheirs, isEnded, to }) => (!isBefore || isRunIn) && !isHum && !(isTold ? isTheirs : isIn && !(isEnded && to > FEW))) }

  /** Each word is doubted then: what would be sent is read back first. */
  doubted(): (text: string, isOther?: boolean) => string[] | undefined {
    const { isOther: was, isDoubt } = this
    return (text, isOther = was) => (isDoubt && isOther === was && text ? wordsOf(text) : undefined)
  }

  /** What of [text], all the words of this recording, is theirs: without what others in the room said. What is not known by its end ([isOver]) goes where they were in the middle of something.
   *  Of words in the other language it says nothing: they stand elsewhere in those. */
  theirs(isOver = false): (text: string, isOther?: boolean) => string {
    const { counted, isOther: was } = this, inMiddle = isOver && this.isInMiddle
    /** Somebody else goes on: the last that Chief told of right before it were another's. */
    const goesOn = ({ from }: Aside): boolean => {
      const before = this.asides.find(({ to }) => to === from)
      return before !== undefined && (before.isTold ? !before.isTheirs : goesOn(before))
    }
    const isIn = (aside: Aside): boolean => {
      if (isOver && this.isLeftOver(aside)) return false
      // Chief took it for another's, and no sentence ends there: it may as well be theirs. It stays, and every word is doubted.
      if (aside.isRunIn && !aside.isHum && aside.isTold && !this.hearsOthers && (aside.to <= FEW || !aside.isEnded)) return true
      if (aside.isTold ? aside.isTheirs : aside.isIn) return true
      if (!isOver || aside.isBefore) return aside.isTheirs ?? (isOver && aside.isBefore === true)
      if (this.mayLimit(aside)) return true
      if (aside.isNext && !this.hearsOthers) return this.isLikely(aside)
      return aside.isTheirs ?? (inMiddle && aside.isNext === true && !goesOn(aside))
    }
    const isOut = this.asides.filter((aside) => !isIn(aside)), last = this.asides.at(-1)
    if (isOver) this.tellsLeft(isOut)
    if (!isOut.length) return (text) => text
    // What came with the last of them, too late for a look.
    const isRest = isOver && last!.to === counted && !last!.isBefore && !last!.isHum && isOut.includes(last!)
    return (text, isOther = was) => isOther !== was ? text : wordsOf(text).filter((_, at) => !(isRest && at >= counted) && !isOut.some(({ from, to }) => at >= from && at < to)).join(' ')
  }

  /** For whoever looks for words that were lost: how many, and why. None of them. */
  private tellsLeft(isOut: Aside[]): void {
    const count = (all: Aside[]) => all.reduce((sum, { from, to }) => sum + to - from, 0), behind = this.asides.filter(({ isBefore }) => !isBefore), left = isOut.filter(({ isBefore }) => !isBefore), ahead = count(isOut) - count(left)
    const why = `${behind.some(({ isTold }) => !isTold) ? 'nobody' : 'Chief'} told, ${behind.some(({ isNext }) => isNext) ? 'one breath' : 'after a pause'}`
    if (behind.length) this.port.log(`chief: words behind theirs · kept=${count(behind) - count(left)} out=${count(left)} · ${why}`)
    if (ahead) this.port.log(`chief: words ahead of theirs · out=${ahead}`)
  }

  /** No word came for a second, as far as the recognizer has listened. A breath can take most of a second, and then their voice is there before its first word
   *  is: that word has a second more, and [more] where it is likely that they go on. So it has from when the Pro heard them again after a pause, however long that
   *  was, but in a room where it hears somebody all the time. */
  private isWordless({ listenedMs }: { listenedMs: number }, more = 0): boolean {
    const back = this.desk.loud.has(this.port.mac) ? undefined : this.back, ms = listenedMs - (back?.ms ?? this.wordAtMs)
    return ms >= WORDLESS_MS + 1_000 + more || (!back && ms >= WORDLESS_MS && !this.port.speaks(this.wordAtMs))
  }

  /** Each sound that the Pro heard since `perhaps`, in ms of the recording: when it was heard, from where on, and to where. */
  private heardSounds: Array<{ at: number; from: number; to?: number; /** The same by this computer's clock. */ endedAt?: number }> = []
  /** How far the recording was ahead of this computer's clock at most: where a cable or a busy computer holds the sound back it is less, and what was just said has not come yet. */
  private aheadMs = -Infinity
  /** How long it still takes until no word of [sound] can come any more. */
  private tellsFor({ endedAt }: { endedAt?: number }): number {
    const ms = this.soundMs()
    return endedAt === undefined ? Infinity : endedAt + this.aheadMs + TOLD_MS + (this.port.words()?.farMs ?? 0) - ms
  }
  /** They were through, and no word came of the last sound that began before their time was up ([due], or as that became known): what sounds after that begins nothing
   *  anew. A word is told a moment after it was said. */
  private isWordlessSince(due: number): boolean {
    const words = this.port.words(), upTo = Math.max(due, this.perhaps?.knownAt ?? 0), sound = this.heardSounds.findLast(({ at }) => at < upTo)
    return this.heardSounds.length > 0 && !this.desk.loud.has(this.port.mac) && (this.perhaps?.known.chance ?? 0) >= EVEN && words !== undefined
      && (!sound || words.listenedMs >= Math.min(sound.from + WORDLESS_MS + 1_000, (sound.to ?? Infinity) + WORD_MS) || this.tellsFor(sound) <= 0)
  }

  /** When they had stopped, as far as that is known. */
  private get stopped(): number { return this.paused === undefined ? this.wordAt : Math.max(this.heardAt - WORD_MS, this.paused - PAUSE_MS) }

  /** Until when they are waited for whose last sound was at [since]. */
  private until(since: number): number {
    const { perhaps } = this, { chance, ready, plain } = perhaps?.known ?? {}
    if (chance === undefined) return Math.max(since + LIGHT.unread, perhaps ? perhaps.at + READ_MS : 0)
    if (chance >= EVEN) {
      const breath = Math.min(BREATH.most, BREATH.ms * Math.max(0, wordsOf(perhaps!.text).length - BREATH.from))
      return since + (plain ? PLAIN_MS : ready ? LIGHT.least + breath : Math.max(LIGHT.most, LIGHT.least + breath))
    }
    const next = READ_AT_MS.find((ms) => ms > perhaps!.silentMs!)
    return Math.min(since + MOST_MS, next === undefined ? Infinity : perhaps!.since + next + READ_LATE_MS)
  }

  /** They have stopped, or no word of theirs comes any more, and it is over once they were waited for. Until then the Pro, which would end it by itself, is told to go on
   *  listening. Asked again at all that changes it. */
  private waits(): void {
    clearTimeout(this.waiting)
    if (this.port.talking() !== 'chief' || !this.talk || !this.madeOut || this.isShut || this.isOverBy) return
    const { paused } = this, now = performance.now(), words = this.port.words()
    // In a room that is never quiet to its ear a pause is the others', and only their last word tells.
    const byWords = (paused === undefined || this.desk.loud.has(this.port.mac)) && words !== undefined && this.isWordless(words, isMiddle(this.perhaps?.known ?? {}) ? this.until(this.wordAt) - this.wordAt - PLAIN_MS : 0)
    const first = this.until(this.perhaps?.since ?? this.stopped), isAll = this.isWordlessSince(first)
    // While others talk the Pro may tell no pause, and a new sound puts off a silence again and again: they are waited for no longer by that, as long as nobody near speaks.
    const most = !this.perhaps || this.port.isNear(this.wordAtMs + WORD_MS) ? Infinity : this.stoodAt === undefined ? this.sureAt + MOST_MS : Math.min(Math.max(this.stoodAt, this.sureAt) + STOOD_MS, this.stoodAt + STOOD_MOST_MS)
    const due = Math.min(most, isAll ? first : byWords ? this.until(this.wordAt) : paused === undefined ? Infinity : this.until(this.stopped))
    // What was begun before then may have been theirs, though it is made out, or asked, only now.
    const asked = this.asides.find(({ askedAt, isTheirs, isIn, begunAt }) => askedAt !== undefined && isTheirs === undefined && !isIn && Math.min(askedAt, begunAt ?? askedAt) < due)
    const over = asked ? Math.max(due, asked.askedAt! + ASIDE_MS) : due
    if (now >= over) {
      if (byWords && paused === undefined) this.desk.loud.add(this.port.mac)
      return this.ends(byWords || paused === undefined ? 'words' : 'ear')
    }
    const every = paused === undefined ? HEARS_HOLD_MS : HOLD_MS
    let last = this.heldAt ?? Math.max(this.heardAt, paused ?? 0)
    if (now >= last + every && !this.isFarther) {
      this.heldAt = last = now
      void this.port.send({ t: 'chief.heard', hold: true })
    }
    // As soon as it is known that the last sound had no word in it.
    const left = this.tellsFor(this.heardSounds.at(-1) ?? {})
    this.waiting = setTimeout(() => this.waits(), Math.min(over - now, last + every - now, left > 0 ? Math.max(left, LOOKS_MS) : Infinity)).unref()
  }

  private ends(by: 'ear' | 'words'): void {
    clearTimeout(this.waiting)
    this.isOverBy = by
    if (this.perhaps) this.perhaps.toldAt = performance.now()
    void this.port.send({ t: 'chief.heard', over: true })
  }

  /** What Chief knows of what `perhaps` [id] told. */
  through(id: string, { room, aside, ...read }: ChiefRead): void {
    const { perhaps } = this, asked = aside && this.asides.find(({ n }) => n === aside.n)
    if (asked) {
      asked.isTold = true
      // Later than it is waited for, it still says whose they are.
      if (asked.isTheirs === undefined) this.settles(asked, aside.isTheirs)
      else asked.isTheirs = aside.isTheirs
    }
    if (perhaps?.id !== id) return
    Object.assign(perhaps.known, read)
    perhaps.knownAt = performance.now()
    if (read.ready) perhaps.readyAt ??= perhaps.knownAt
    if (read.chance !== undefined) {
      if (read.chance >= EVEN) this.stands(this.stoodAt ?? perhaps.since)
      const silentMs = performance.now() - perhaps.since
      perhaps.reads++
      perhaps.silentMs = READ_AT_MS.findLast((ms) => ms <= silentMs) ?? READ_AT_MS[0]!
    }
    // Their time is over, and it was not they who spoke.
    if (room && this.port.talking() === 'chief' && !this.isShut && !this.isOverBy) return this.ends('words')
    this.waits()
  }

  /** What came of a pause, and how long it was since their last word, for whoever sets those times. */
  private waited(how: 'went on' | 'over' | 'they tapped'): void {
    if (!this.perhaps) return
    const { since, known: { chance, ready }, reads, silentMs, readyAt, toldAt } = this.perhaps, now = performance.now(), after = (at: number | undefined) => (at === undefined ? '-' : `${Math.round(at - since)}ms`)
    const sound = this.heardSounds.at(-1), voiced = sound && this.port.mayHaveSpoken(Math.max(0, sound.from - HEARD_MS), (sound.to ?? Infinity) + HEARD_MS)
    this.port.log(`chief: paused · through=${chance?.toFixed(2) ?? '-'} read=${reads} silent=${silentMs === undefined ? '-' : `${silentMs / 1_000}s`} ready=${ready ? 'yes' : '-'} · ${how} after ${after(this.back?.at ?? now)} · ready=${after(readyAt)} told=${after(toldAt)} sounds=${this.heardSounds.length}${sound ? ` last=${after(sound.at)} long=${sound.to === undefined ? '-' : `${Math.round(sound.to - sound.from)}ms`} voiced=${voiced}ms` : ''}`)
  }

  /** Chief thinks about it as it stands. */
  private guess({ text, unsure }: { text: string; unsure: string[] }): void {
    if (!this.talk) return
    if (this.perhaps) {
      this.perhaps.unsure = unsure
      return
    }
    const id = randomUUID(), loud = this.port.loud(), since = this.stopped, at = performance.now()
    if (this.desk.tell({ perhaps: { id, text, silentMs: Math.round(at - since), ...((this.isLate || this.isFarther) && { late: true as const }), ...doubts(unsure), ...loudness(loud) } })) {
      this.heardSounds = this.heardSounds.filter(({ at }) => at > since)
      this.perhaps = { id, text, isFinal: false, unsure, loud, since, at, known: {}, reads: 0 }
      // Their own low voice is not somebody else's: where Chief does not say that it was (`room`), it is theirs, and the Pro hears of it.
      clearTimeout(this.softly)
      if (this.isFarther) this.softly = setTimeout(() => {
        if (this.perhaps?.id !== id || this.isOverBy || !this.isFarther || this.port.talking() !== 'chief') return
        this.isSoft = true
        // A word, and no hold: behind one alone the Pro takes a hold, and the end of it.
        void this.port.send({ t: 'chief.heard' })
        this.waits()
      }, ASIDE_MS).unref()
    }
  }

  /** It was not all. */
  private drops(): boolean {
    const { perhaps } = this
    this.perhaps = undefined
    return perhaps !== undefined
  }

  /** The note is over. Its words are asked for once more, which takes a moment: when every one of them was sure at the pause,
   *  and none came after it, they are known, and Chief has them now. So has he a question as it was at the pause: where its last words are others, he thinks anew,
   *  and nothing was sent by it (`mayChange`). Not while there is a doubt whose the words behind them are. */
  ended(): string | undefined {
    this.paused = undefined
    if (!this.perhaps || this.isDoubt) return undefined
    const { id, text, unsure, loud, isFinal, isHeard, known } = this.perhaps
    if (!isFinal && !(isHeard && known.asks && !unsure.length)) return undefined
    this.told = { id, text, ...(!isFinal && { mayChange: true }) }
    this.heard(text, 0, undefined, unsure, false, loud)
    return text
  }

  private speaks(is: boolean): void {
    if (this.speaking === is) return
    this.speaking = is
    this.desk.tell({ speaking: is })
  }

  /** The note that is recorded, or the talk that is on, for what is made out later of what is said in it now. */
  get current(): object | null { return this.note ?? this.talk ?? null }
  /** Another talk than [of] is on by now. */
  isPast(of: object | null): boolean { return this.talk !== undefined && this.talk !== of }

  /** They began by the light, something waits, and nobody has said a word: the room's voices end a recording as theirs do, and keep the
   *  Pro from saying so itself. Chief is told, once a talk, and the light thinks until what waits is brought. */
  leads(): boolean {
    const { talk } = this
    if (!talk || talk.began !== 'they' || talk.turns || talk.about || talk.isLed || talk.hasLetters || this.isShut || !this.lightThinks || !this.desk.rows.length) return false
    talk.isLed = true
    this.isUnknown = false
    this.think(undefined, LEAD_MS)
    return this.desk.tell({ nothing: true })
  }

  /** Not over what is said, nor where they shut it for good. */
  get mayOpen(): boolean { return !this.isShut && !this.clip }

  /** They said something that is still being made out: the microphone opens meanwhile, for what is left of their time. Anew it
   *  never closed in an office: the Pro hears a voice in every recording there, and the talk went on for minutes with nobody
   *  in it (2026-12-29). */
  listensOn(): void {
    this.lightThinks = this.isUnknown = false
    this.listens = performance.now() + LISTEN_MS
    this.port.listens()
    void this.port.send({ t: 'chief.end' })
  }

  /** What a note to Chief says, [ms] after its end, '' when nothing was made out of it. Whatever was being said is over: they
   *  talked. [known]: what `ended` said of it. [unsure]: the words of it that are doubted. [isLate]: it came after `listensOn`.
   *  [loud]: how loud the voice in it was, in dB of full scale. [of]: the talk it was recorded in.
   *  [tooMany]: the recording was rejected by the speech rate check, or no word was made out of its speech, so Chief may ask again without seeing the words. */
  heard(text: string, ms?: number, known?: string, unsure: string[] = [], isLate = false, loud?: number, of: object | null = this.current, tooMany = false): void {
    // What was told as it ended is acted on by now, and said over again it is nothing new. Chief is told all of any other under the same id, and
    // knows by that what it did already (talk.ts).
    if (!tooMany && known !== undefined && moreIn(text, known) === '') {
      if (this.told?.mayChange && this.told.text === known) this.desk.tell({ sure: { id: this.told.id } })
      this.told = undefined
      return
    }
    // That nothing was made out in the talk before says nothing to this one: it had brought what waits over their first words.
    if (!text && this.isPast(of)) {
      if (!this.talk!.hasRecorded) this.speaks(false)
      return
    }
    const { perhaps } = this
    this.perhaps = undefined
    if (!isLate) this.isUnknown = false
    // It was all, and what Chief began on it at the pause stands.
    const isAll = perhaps !== undefined && isSame(text, perhaps.text)
    // It was nothing, and what Chief says by now, or is about to, answers the words before it.
    const isBeside = !text && this.clip !== undefined
    // Nor does that recording itself, made out once more, end news that was begun since: nobody spoke into that. It was told nowhere then (2027-01-02).
    const isAgain = known !== undefined && this.told?.text === known && this.clip?.news === true
    if (isBeside) this.clip!.go()
    else if (!isAgain) this.cut(true)
    // These were made out, whatever became of those before them.
    if (text && this.owes === 'away') this.owes = undefined
    // Words end it by themselves.
    if (text) this.speaking = false
    else this.speaks(false)
    if (!isBeside) this.listens = 0
    const note = isAll ? perhaps.id : known !== undefined && this.told?.text === known ? this.told.id : randomUUID()
    const told = this.desk.tell({ heard: { id: note, text, ...(ms !== undefined && { ms: Math.round(ms) }), ...doubts(unsure), ...(text && loudness(loud)), ...(tooMany && { tooMany: true as const }), ...(known === undefined && this.told?.mayChange && this.told.id === note && { mayChange: true as const }) } })
    // Made out after their talk was over: Chief has them, and no talk begins with them that the Pro knows nothing of.
    if (text && !this.talk && of) return
    if (text) this.goes('they').turns++
    // What the light thinks about already goes on: what waits, or words before this.
    if (isBeside || (!text && this.thinking) || (!text && !tooMany && this.leads())) return
    // Its microphone is open again already: these are answered as long as nobody says more.
    if (!isLate && this.port.talking() === 'chief') {
      if (text) this.late = note
      return this.speaks(true)
    }
    // The light listens and does not think: its microphone opened early, or Chief has spoken since. As long as nobody says more, this
    // is answered.
    if (isLate || !this.lightThinks) {
      if (text) this.late = note
      return
    }
    this.think(note)
    if ((!text && !tooMany) || !told || this.desk.outSince !== undefined) this.end()
  }

  /** What of a note that nobody ended was theirs, as it was followed, where that is known: another transcriber's words stand elsewhere, and of those it says nothing. */
  followed(note: object | null): string | undefined { const { isByTime, theirs } = note as Note; return isByTime ? theirs : undefined }

  /** What a note for an agent says, [ms] after its end, [note] as `current` was then: '' where nothing was made out of it. [spokenMs]: so long somebody spoke in it. One that nobody ended goes as
   *  far as a word of it was as near as theirs; one that they ended goes always, and whole. */
  noteSaid(note: object | null, text: string, { ms, loud, spokenMs, isHeard }: { ms: number; loud?: number; spokenMs: number; isHeard: boolean }): void {
    const its = note as Note, { to, isByTime, theirs, isCut } = its, isFar = this.isFar(loud)
    if (text ? isByTime && theirs === undefined && isFar : isFar || !isHeard || spokenMs < SPOKE_MS) return
    if (its.isSaid) return
    its.isSaid = true
    // What the room said since, while nobody ended it, is none of theirs.
    if (isByTime && theirs !== undefined) text = wordsOf(text).slice(0, wordsOf(theirs).length).join(' ')
    if (!isByTime && text && loud !== undefined) this.louds = [...this.louds, loud].slice(-LOUDS)
    this.desk.talked(to)
    // Its agent sees that the end is missing.
    this.desk.noted({ id: randomUUID(), text: isCut && text ? `${text.replace(/[\s.…]+$/u, '')}…` : text, to, ...loudness(loud), ...(isByTime && { isLeft: true as const }) }, Date.now() - ms)
  }

  private unwants(): void {
    clearTimeout(this.wants?.timer)
    this.wants = undefined
  }

  /** A `chief.*` frame of the Pro's. Anything not as chief.md has it does nothing. */
  frame(msg: Frame): void {
    const { t, id } = msg, clip = [this.clip, this.ending].find((one) => one?.id === id)
    if (t === 'chief.ack') {
      if (typeof msg.offset === 'number') clip?.acked(msg.offset)
    } else if (t === 'chief.played') {
      clip?.played(msg.ok === true)
    } else if (t === 'chief.control' && msg.op === 'voices') {
      // People began to talk near it, or are through: no touch, and no sign of whom it is.
      if (msg.by === 'on' || msg.by === 'off') this.near(msg.by === 'on')
    } else if (t === 'chief.control' && this.paced()) this.touched(msg)
  }

  private near(is: boolean): void {
    if (is !== this.hasNear) this.port.log(`chief: voices near it ${is ? 'on' : 'off'}`)
    clearTimeout(this.nearEnd)
    this.nearEnd = is ? setTimeout(() => this.near(false), NEAR_MS).unref() : undefined
    this.desk.near()
  }

  private touched({ op, decision, mode, by, to, screen }: Frame): void {
    if (op === 'talk' || op === 'next' || op === 'stop' || op === 'seen') {
      this.here()
      this.broke = undefined
      if (this.desk.outSince !== undefined) {
        if (op === 'stop') this.cut()
        void this.desk.looks().then((isOut) => { if (isOut && performance.now() - this.outSaidAt >= OUT_AGAIN_MS) this.saysOut() })
        return
      }
    }
    switch (op) {
      case 'talk':
        // They lead, whatever was before it.
        this.over('lost')
        this.goes('they')
        if (this.desk.isDeaf) {
          this.owes = 'limit'
          this.tellsWhy()
          // Whether somebody listens again shows as this one opens.
          this.port.listens()
          return
        }
        this.desk.tell({ touch: op })
        return
      case 'next':
        if (isAgent(to)) {
          this.over('tap')
          this.port.focus(to)
          this.desk.deps.soon()
          this.wants = { to, timer: setTimeout(() => { this.wants = undefined; this.port.log(`chief: no clip in ${NEWS_MS / 1_000}s`) }, NEWS_MS).unref() }
          this.desk.tell({ touch: op, to })
          return
        }
        if (!isDecision(decision)) return
        this.goes('they').about = decision
        this.desk.deps.soon()
        this.cut()
        this.think()
        if (!this.desk.tell({ touch: op, decision })) this.end()
        return
      case 'mode':
        if (!MODES.includes(mode as Mode)) return
        this.here()
        this.desk.tell({ mode: mode as Mode })
        return
      case 'screen':
        if (screen !== 'light' && screen !== 'live' && screen !== 'decisions') return
        // It says so after each greeting too, and that is no touch of theirs.
        if (this.screen !== undefined && this.screen !== screen) this.here()
        this.screen = screen
        this.desk.tell({ screen })
        return
      case 'nothing':
        if (!this.talk || this.talk.isLed || this.talk.hasLetters) return
        this.talk.isLed = true
        this.listens = performance.now() + LISTEN_MS
        this.desk.tell({ nothing: true })
        return
      case 'over':
        // That of the clip before it, which the Pro may tell a moment after the touch: once a word on that was heard, it is no clip any more.
        if (by === 'end' && this.clip?.own?.isAside) return
        // The Pro ends a talk so behind a clip of which it played nothing, too: that was no goodbye.
        if (by === 'tap') this.broke = undefined
        if (by === 'end' && this.fails(true)) return this.over('lost')
        this.over(by === 'tap' || by === 'end' ? by : 'silence')
        return
      case 'seen':
        this.desk.tell({ seen: true })
        return
      case 'last':
        this.isShut = true
        this.isByItself = by !== 'tap'
        // With that they have sent what they were saying to him.
        if (by === 'tap') this.desk.tell({ touch: 'shut' })
        return
      case 'pause':
        this.paused = performance.now()
        this.back = this.heldAt = undefined
        if (this.heardSounds.length) {
          const last = this.heardSounds.at(-1)!
          last.to ??= this.soundMs() - PAUSE_MS
          last.endedAt ??= this.paused - PAUSE_MS
        }
        this.hasVoice = true
        this.desk.nears()
        this.listened()
        return
      case 'resume': {
        // They speak on, or somebody at another desk does: what Chief began stands until there is a new word.
        this.paused = this.isOverBy = undefined
        this.back = { at: performance.now(), ms: this.soundMs() }
        this.heardSounds.push({ at: this.back.at, from: this.back.ms })
        if (this.perhaps) this.perhaps.isFinal = this.perhaps.isHeard = false
        this.waits()
        return
      }
      case 'stop':
        this.cut()
        this.settle()
        this.listens = 0
        this.desk.tell({ touch: op })
        return
      case 'wakeDisplay':
        // A touch on a dark glass. Nothing else lights a locked computer's display.
        if (this.asleep) this.desk.deps.wakeDisplay()
    }
  }

  /** How much of this recording there is by now. */
  private soundMs(): number {
    const words = this.port.words(), ms = words ? words.listenedMs + words.behindMs : 0
    if (words) this.aheadMs = Math.max(this.aheadMs, ms - performance.now())
    return ms
  }

  private paced(): boolean {
    const now = performance.now()
    if (this.touches.length === TOUCHES_PER_SECOND && now - this.touches[0]! < 1_000) return false
    this.touches.push(now)
    if (this.touches.length > TOUCHES_PER_SECOND) this.touches.shift()
    return true
  }

  // ── thinking ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** The Pro ends it by itself after a minute; after less it is told. */
  private think(note?: string, ms = THINK_MS): void {
    this.settle()
    this.lightThinks = true
    this.thinking = { note, timer: setTimeout(() => {
      this.port.log(`chief: no answer in ${ms / 1_000}s`)
      if (ms < THINK_MS) this.end()
      else this.settle()
    }, ms).unref() }
  }

  /** The light thinks no more, and the Pro knows it already. */
  private settle(): void {
    clearTimeout(this.thinking?.timer)
    this.thinking = undefined
    this.lightThinks = false
  }

  /** Nothing is said to it, and the microphone opens again. [renews]: it was for Chief, and their time begins anew. [answers]: what is ended;
   *  a word that was made out late is answered with nothing while the light thinks about what they said after it. */
  end(renews = false, answers?: string): void {
    if (!this.thinking || (answers !== undefined && answers !== this.thinking.note)) return
    // They would be listened to anew, and hear nothing to it.
    if (this.isMute) return this.leaves('lost')
    if (this.desk.isDeaf) this.owes = 'limit'
    if (this.owes) {
      clearTimeout(this.thinking.timer)
      this.thinking = undefined
      if (this.tellsWhy()) return
    }
    this.settle()
    this.listens = performance.now() + LISTEN_MS
    if (renews && this.talk) {
      this.talk.freshAt = Math.max(this.talk.freshAt, this.saidAt)
      this.talk.loud = this.saidLoud ?? this.talk.loud
    }
    if (this.mayOpen && this.talk) this.port.listens()
    void this.port.send({ t: 'chief.end', ...(renews && { renews }) })
  }

  // ── the clip ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** Takes a clip the Pro would take now, or its first piece. What came of it all is told on Chief's line, once. */
  say(clip: ChiefClip, own?: Clip['own']): boolean {
    if ((!clip.text && !own) || !this.takes(clip, own)) return false
    // It answers what was said before the words that the light thinks about: once it sounds the light thinks no more, and those are answered after it.
    if (clip.answers !== undefined && this.thinking?.note !== undefined && this.thinking.note !== clip.answers) this.late = this.thinking.note
    const pieces: Array<[text: string, isLast: boolean]> = []
    let begins = (_is: boolean): void => {}
    const begun = new Promise<boolean>((resolve) => { begins = resolve })
    const mine: Clip = { begun, begins, still: clip.answers === undefined ? STILL_MS : ANSWER_STILL_MS, id: clip.id, ...(clip.to !== undefined && { to: clip.to }), ...(clip.voice !== undefined && { voice: clip.voice }), ...(clip.news && { news: true }), stop: new AbortController(), ends: false, isWhole: false, own,
      go: () => { mine.waits = undefined }, hush: () => {}, over: Promise.resolve(),
      add: (...piece) => { pieces.push(piece) }, acked: () => {}, played: () => {}, told: (ok) => {
        mine.told = () => {}
        begins(false)
        if (this.clip === mine) {
          this.clip = undefined
          // An answer that was not heard leaves the light thinking, or holding half a clip: both end with this.
          if (!ok) this.end()
        }
        if (!own) this.desk.tell({ said: { id: clip.id, ok } })
        else if (own.isAside && this.desk.outSince !== undefined && !this.isGone) this.leavesLight()
        mine.after?.()
        this.tellsWhy()
        if (!this.hasCable) this.port.over()
      } }
    this.clip = mine
    this.broke = undefined
    this.add(clip)
    // Left unhandled, a throw here would end the whole devices process.
    mine.over = this.speak(mine, clip.about, pieces).then((ok) => mine.told(ok)).catch((error: unknown) => this.port.log(`chief: clip · ${errorKind(error)}`)).finally(() => {
      if (this.ending === mine) this.ending = undefined
    })
    return true
  }

  /** The Pro lost something on the way: a frame of sound has no number, so it may be the one that is not answered yet. */
  lost(): void { this.clip?.lost?.() }

  /** A piece of the clip it says: false after the last. */
  add({ text, ends, more }: ChiefClip): boolean {
    const { clip } = this
    if (!clip || clip.isWhole) return false
    clip.ends = ends === true || this.desk.isDeaf
    // They would answer it, and nobody would hear.
    if (clip.ends && ends !== true && !more && !this.desk.isDeafTold) this.owes = 'limit'
    clip.isWhole = !more
    clip.add(text, !more)
    return true
  }

  private takes({ answers, to, news }: ChiefClip, own: Clip['own']): boolean {
    if (this.asleep || this.isMute || this.clip || (this.isUpdating && !this.talk)) return false
    // An agent never speaks by itself: they pressed its green key, and wait for it.
    if (to !== undefined) return this.wants?.to === to
    if (answers !== undefined) return answers === this.thinking?.note || (answers === this.late && this.talks && !this.madeOut)
    // Words of its own while the person waits for an answer to theirs would come out of nowhere: only a touch asks for any.
    if (this.thinking) return this.thinking.note === undefined
    const talking = this.port.talking()
    // What they have begun to ask is answered first: held until the Pro knows whose voice that is, news lay before the answer.
    if (news && talking !== undefined && (this.port.hasSpeech() || this.port.words()?.text)) return false
    // In a talk it goes on before the person has begun: the Pro knows whether they have, and refuses it then. While they record
    // a note to an agent it takes it, for after the note. It begins none while quiet.
    return this.talk ? talking !== 'chief' || performance.now() < this.listens : (!this.desk.deps.quiet.isQuiet() || own?.isAside === true) && (!talking || own?.isOver === true)
  }

  /** Nobody is to hear the clip any more. [isUntold]: the Pro does not know that. With half of a clip it would wait for the rest, for 25
   *  seconds, and take nothing else. */
  private cut(isUntold = false): void {
    const { clip } = this
    this.clip = undefined
    if (isUntold && clip?.sounds) {
      this.ending = clip
      clip.hush()
    } else clip?.stop.abort()
    clip?.told(false)
  }

  /** Whether all of it was heard. Never rejects. */
  private async speak(clip: Clip, about: string | undefined, pieces: ReadonlyArray<[text: string, isLast: boolean]>): Promise<boolean> {
    const { signal } = clip.stop
    const asked = performance.now()
    const since = (at: number): number => Math.round(at - asked)
    try {
      const voice = await this.desk.voice()
      if (!voice || signal.aborted) return false
      let grew = (): void => {}
      const hushed = new AbortController(), speech = new Speech(voice, AbortSignal.any([signal, hushed.signal]), () => grew(), clip.voice)
      let next: NodeJS.Timeout | undefined
      clip.hush = () => {
        clearTimeout(next)
        hushed.abort()
        speech.say('', true)
      }
      clip.add = (text, isLast) => {
        clearTimeout(next)
        // Chief went on to something else: what is said ends here.
        if (!isLast) next = setTimeout(() => { clip.isWhole = true; speech.say('', true) }, NEXT_MS)
        speech.say(text, isLast)
      }
      if (clip.own?.isAside === false) speech.length = SILENT_BYTES
      for (const piece of pieces) clip.add(...piece)
      let first: number | undefined
      const played = await this.play(clip, speech, about, (more) => { grew = more }, () => {
        first = performance.now()
        clip.sounds = true
        clip.begins(true)
        if (clip.own?.isAside) return
        if (clip.to !== undefined) this.unwants()
        else {
          const talk = this.goes('Chief')
          talk.turns++
          talk.about = about ?? talk.about
        }
        if (!clip.own) this.desk.tell({ speaks: { id: clip.id, voice: since(speech.began ?? first), began: since(first) } })
      }).finally(() => clearTimeout(next))
      if (speech.fault !== undefined && !signal.aborted && !hushed.signal.aborted) this.port.log(`chief: not all said · ${errorKind(speech.fault)}`)
      this.port.log(`chief: clip ${(speech.length / 32_000).toFixed(1)}s${speech.isWhole ? '' : ' · not all of it'}${first === undefined ? '' : ` · voice ${since(speech.began ?? first)}ms, there ${since(first)}ms`} · ${played}`)
      return played === 'played' && speech.isWhole
    } catch (error) {
      if (!signal.aborted) this.port.log(`chief: not said · ${errorKind(error)}`)
      return false
    }
  }

  /** The clip to the Pro as it is made, a frame at a time, and what became of it, in the log's words. [heed] is given what
   *  to call as there is more of it. */
  private async play(clip: Clip, speech: Speech, about: string | undefined, heed: (grew: () => void) => void, began: () => void): Promise<string> {
    const { id, stop: { signal } } = clip
    let held = 0
    /** The Pro has the whole clip, and its length. */
    let isHeld = false
    let last = false
    let over: string | undefined
    /** As the Pro was told. */
    let ends: boolean | undefined
    let answer = false
    let wake = (): void => {}
    let soon = (): void => {}
    /** Until the Pro says something new, there is more to send, or [ms]. */
    const word = (ms?: number): Promise<void> => new Promise((resolve) => {
      let timer = ms === undefined ? undefined : setTimeout(resolve, ms)
      wake = () => {
        clearTimeout(timer)
        resolve()
      }
      soon = () => {
        clearTimeout(timer)
        timer = setTimeout(resolve, AGAIN_MS)
      }
    })
    let isIdle = false
    heed(() => { if (isIdle) wake() })
    clip.go = () => {
      clip.waits = undefined
      if (isIdle) wake()
    }
    const end = (what: string): void => {
      over ??= what
      wake()
    }
    clip.acked = (at) => {
      if (at === -1) {
        // They gave up on it.
        if (clip.to !== undefined) return end('refused')
        // A voice is in the microphone, and it may be the room's: this is said once it is known to be. Or that recording is just over, and
        // the light thinks by now: to say it then as an answer would be one to words that nobody has read yet.
        const isRecording = this.port.talking() === 'chief'
        if (held || !(isRecording || this.lightThinks !== answer)) return end('refused')
        if (isRecording || this.isUnknown) clip.waits = true
        ends = undefined
        return wake()
      }
      // A late word: only its end is waited for.
      if (isHeld) return
      if (last && at === speech.length) {
        isHeld = true
        if (!clip.ends) this.port.listens()
      }
      // No more than before: its speaker still has the last clip, or this is the late word on a frame sent twice. Waited
      // on a moment more, so the second does not have the next frame sent twice too.
      else if (at <= held) { if (at === held && held < speech.length) soon(); return }
      else if (at > speech.length) return
      if (at > held) {
        // It speaks from here on, or in a moment: it thinks no more.
        if (!held) { began(); this.settle() }
        // Where to go on, also when that is less than was sent.
        held = at
      }
      wake()
    }
    clip.played = (ok) => {
      end(ok ? 'played' : 'not played')
      if (this.talk) this.talk.freshAt = performance.now()
      if (ok) this.listens = clip.ends ? 0 : performance.now() + LISTEN_MS
      // What an agent has for them they have heard as far as they wanted, where they stopped it.
      if (!ok && !clip.own && !clip.ends && clip.to === undefined) this.broke = { id, at: performance.now() }
      clip.told(clip.to !== undefined && !ok ? true : ok && speech.isWhole)
      if (clip.to !== undefined) this.desk.talked(clip.to)
    }
    signal.addEventListener('abort', () => end('cut'), { once: true })
    if (signal.aborted) return 'cut'

    await this.ending?.over
    let moved = 0, waits = ACK_MS
    while (!isHeld && !over) {
      // Said now, it would be the answer to words that nobody has read yet.
      if (!held && this.isUnknown) clip.waits = true
      if (clip.waits || (held === speech.length && !speech.isOver)) {
        isIdle = true
        await word()
        isIdle = false
        moved = performance.now()
        continue
      }
      // The voice made nothing at all.
      if (speech.length === 0) return 'no sound'
      const from = held, to = Math.min(from + PART_BYTES, speech.length)
      last = speech.isOver && to === speech.length
      // Once there is sound, and again if its last piece says otherwise.
      if (ends === undefined || (last && clip.ends !== ends)) {
        if (ends === undefined) {
          moved = performance.now()
          answer = this.lightThinks
        }
        ends = clip.ends
        if (!await this.port.send({ t: 'chief.say', id, answer, ...(about !== undefined && { about }), ...(clip.to !== undefined && { to: clip.to }), ends })) return 'not sent'
      }
      // Listening before it is written: the word on it can come before the write's own end.
      const next = word(held ? waits : Math.min(waits, clip.still - (performance.now() - moved)))
      clip.lost = wake
      await this.port.sound(frameOf(id, from, last ? speech.length : 0, speech.pcm.subarray(from, to)))
      await next
      clip.lost = undefined
      const isStill = (): boolean => held === from && !isHeld && !over && performance.now() - moved >= (held ? NEXT_MS : clip.still)
      // A process that stood still runs its clocks before it reads the port: what lies there is heard first.
      if (isStill()) await new Promise((resolve) => { setImmediate(resolve) })
      waits = held > from ? ACK_MS : Math.min(2 * waits, ACK_MOST_MS)
      if (held > from) moved = performance.now()
      else if (isStill()) return 'not taken'
    }
    while (!over) {
      // One that came as they record a note to an agent is spoken once that has gone.
      const recorded = this.port.talking() === 'agent'
      await word(speech.length / 32 + PLAYED_MS)
      if (!recorded && this.port.talking() !== 'agent') break
    }
    return over ?? 'not heard of again'
  }
}

/** A lone letter, as a transcriber writes a noise: no word where nobody was heard. In other scripts one is a whole word ("네"),
 *  and so is "ừ"; what a hum means is Chief's to say. */
export const isLetter = (text: string): boolean => /^[^\p{L}\p{M}\p{N}]*[a-z][^\p{L}\p{M}\p{N}]*$/iu.test(text)

const doubts = (unsure: string[]): { unsure?: string[] } => unsure.length > 0 ? { unsure } : {}
const loudness = (loud: number | undefined): { loud?: number } => loud === undefined ? {} : { loud }
const isDecision = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,24}$/.test(id)
/** As a Pro holds an agent's id, its end included (`ID_MAX`). */
const isAgent = (id: unknown): id is string => typeof id === 'string' && id !== '' && Buffer.byteLength(id) < 48

/** [text] on one line, at a word's end where it is longer than a row, or than what is left of one. */
function cutToRow(text: string, most = ROW_BYTES): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (Buffer.byteLength(flat) <= most) return flat
  let cut = ''
  for (const letter of flat) {
    if (Buffer.byteLength(cut + letter) > most - 3) break
    cut += letter
  }
  return `${cut.replace(/\s+\S*$/, '')}…`
}

const lettersOf = (text: string): number => text.replace(/[^\p{L}\p{N}]+/gu, '').length
const wordsOf = (text: string): string[] => text.split(/\s+/).filter(Boolean)
const isMiddle = ({ chance }: ChiefRead): boolean => chance === undefined || chance < EVEN

/** `u32 id, u32 offset, u32 total`, 0 while that is not known, then the sound from [offset]. */
function frameOf(id: number, offset: number, total: number, sound: Buffer): Buffer {
  const head = Buffer.alloc(12)
  head.writeUInt32LE(id, 0)
  head.writeUInt32LE(offset, 4)
  head.writeUInt32LE(total, 8)
  return Buffer.concat([head, sound])
}
