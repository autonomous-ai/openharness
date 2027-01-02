import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChiefClip, ChiefLine, ChiefRead, ChiefRow, VoiceAccess } from '../chief/types.js'
import { OUT } from '../chief/standby.js'
import { usedUpSaid } from '../chief/usedUp.js'
import { ChiefDesk, type ChiefDeskDeps, type ChiefPort } from './chiefPro.js'
import { loud } from './chiefLoud.js'
import { VoiceLevel } from './voiceLevel.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** Everything that waits on nothing has run. */
const settled = () => vi.advanceTimersByTimeAsync(0)
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** A voice that says [seconds] of sound for anything. Each byte is where it is in the clip, so a test sees what landed. */
const soundOf = (seconds: number): Buffer => Buffer.from(Uint8Array.from({ length: Math.round(seconds * 16_000) * 2 }, (_, i) => i * 7 + (i >> 9)))
const voiceOf = (seconds = 1): VoiceAccess => ({ async *speak() { yield soundOf(seconds) } })

/**
 * A Harness Pro's end of a clip, by its firmware's own rules (devices/harness-pro/docs/chief.md "On the cable"): the next
 * bytes are kept, any others answered with where to go on, and nothing is kept while the clip before still leaves the
 * speaker. It speaks from 250 ms in hand, or from the last frame, which alone has the length; 25 s dry, it is over.
 */
class FakePro {
  readonly frames: Array<{ t: string; [key: string]: unknown }> = []
  /** What it was told of the words of a recording, and when. */
  readonly told: Array<[at: number, what: 'word' | 'hold' | 'over']> = []
  readonly logged: string[] = []
  readonly starts: number[] = []
  /** What the speaker had, once a clip was whole. */
  spoken: Buffer | undefined
  /** When it began to speak, and whether it opens the microphone after it. */
  began: number | undefined
  listens = false
  thinking = false
  asked = false
  /** A finger is on its glass: Chief begins nothing there. */
  refuses = false
  talks: ReturnType<ChiefPort['talking']>
  /** The open microphone has heard nothing yet (`unheard`). */
  unheard = false
  speakerBusy = false
  /** The next frames that never arrive, and the next words on them that do not. */
  lostFrames = 0
  lostAcks = 0
  /** Half of a frame is kept. */
  short = 0
  /** A whole clip is said to its end at once; else the test says when. */
  plays = true
  up = true
  clip: { id: number; bytes: Buffer; total: number; ends: boolean } | undefined
  private dry: NodeJS.Timeout | undefined
  pro!: ReturnType<ChiefDesk['connect']>

  /** Told that a talk is over, once for each. */
  overs = 0
  /** Told that its microphone opens soon. */
  opens = 0
  lang = 'en'
  /** The words of the note under way, as the transcriber has them so far. */
  words: ReturnType<ChiefPort['words']>
  /** The end of its sound is as loud as their voice. */
  isLoud = false
  isNear = true
  /** For how many ms of it somebody may have spoken from there on. */
  voiced = (_from: number, _to?: number): number => Infinity
  /** What its microphone heard, where the test plays that. */
  hears: VoiceLevel | undefined
  /** Where in the sound the first near voice is. */
  nearFromMs = 0
  /** How loud that is in it so far. */
  loud: number | undefined
  /** Somebody speaks in it, by the sound alone. */
  hasSpeech = true
  /** The agents whose pane came up. */
  readonly focused: string[] = []
  readonly port: ChiefPort = {
    mac: 'pro-1',
    words: () => this.words,
    speaks: () => this.isLoud,
    isNear: (from: number, to = Infinity) => this.hears ? this.hears.isNear(from, to) : to < this.nearFromMs ? false : this.isNear,
    isNearAnew: (from: number) => this.hears ? this.hears.isNearAnew(from) : this.port.isNear(from),
    mayHaveSpoken: (from, to) => this.voiced(from, to),
    isOneBreath: (from: number, to: number) => this.hears?.isOneBreath(from, to) ?? false,
    runsIn: (to: number) => this.hears?.runsIn(to) ?? false,
    behindNear: (from: number, to: number) => this.hears?.behindNear(from, to) ?? { share: 0, isPause: false },
    loud: () => this.loud,
    hasSpeech: () => this.hasSpeech,
    focus: (agentId) => { this.focused.push(agentId) },
    asleep: false,
    listens: () => { this.opens++ },
    over: () => { this.overs++ },
    lang: () => this.lang,
    talking: () => this.talks,
    log: (line) => { this.logged.push(line) },
    send: async (frame) => {
      if (!this.up) return false
      this.frames.push(structuredClone(frame))
      if (frame.t === 'chief.heard') this.told.push([performance.now(), frame.over ? 'over' : frame.hold ? 'hold' : 'word'])
      if (frame.t === 'chief.end') this.thinking = false
      if (frame.t === 'chief.say') {
        // Once more under its id: only that is new.
        if (this.clip?.id === frame.id) { this.clip!.ends = frame.ends === true; return true }
        const wanted = (frame.to !== undefined && !this.thinking) || (this.thinking ? frame.answer === true || this.asked : frame.answer !== true && !this.refuses)
        this.began = undefined
        this.clip = wanted && (!this.talks || this.unheard) ? { id: frame.id as number, bytes: Buffer.alloc(0), total: 0, ends: frame.ends === true } : undefined
      }
      return true
    },
    sound: async (packet) => {
      if (!this.up) throw new Error('the port is closed')
      const [id, offset, total] = [packet.readUInt32LE(0), packet.readUInt32LE(4), packet.readUInt32LE(8)]
      let part = packet.subarray(12)
      expect(part.length).toBeLessThanOrEqual(4_096)
      // The length is in the last frame, and in no other. Only that one may have no sound.
      if (total > 0) expect(offset + part.length).toBe(total)
      else expect(part.length).toBeGreaterThan(0)
      this.starts.push(offset)
      if (this.lostFrames > 0) { this.lostFrames--; return }
      const { clip } = this
      if (!clip || clip.id !== id) return this.ack(id, -1)
      if (!this.speakerBusy && offset === clip.bytes.length && !clip.total) {
        if (this.short > 0) { this.short--; part = part.subarray(0, 2_048) }
        clip.bytes = Buffer.concat([clip.bytes, part])
        if (clip.bytes.length === total) clip.total = total
      }
      this.ack(id, clip.bytes.length)
      if (this.began === undefined && (clip.bytes.length >= 8_000 || clip.total > 0)) {
        this.began = performance.now()
        this.thinking = false
      }
      clearTimeout(this.dry)
      if (clip.total > 0 && this.spoken !== clip.bytes) {
        this.spoken = clip.bytes
        this.listens = !clip.ends
        if (this.plays) this.say({ t: 'chief.played', id, ok: true })
      } else if (this.began !== undefined && !clip.total) {
        const left = clip.bytes.length / 32 - (performance.now() - this.began)
        this.dry = setTimeout(() => { this.clip = undefined; this.say({ t: 'chief.played', id, ok: false }) }, left + 25_000)
      }
    },
  }
  ack(id: number, offset: number): void {
    if (this.lostAcks > 0) { this.lostAcks--; return }
    this.say({ t: 'chief.ack', id, offset })
  }
  say(frame: { t: string; [key: string]: unknown }): void { this.pro.frame(frame) }
  control(op: string, over: Record<string, unknown> = {}): void {
    if (op === 'next') { this.thinking = true; this.asked = true }
    this.say({ t: 'chief.control', op, ...(op === 'next' && { decision: 'd1' }), ...over })
  }
  /** The person said something to Chief, and it was turned to words. */
  note(text: string): void {
    this.thinking = true
    this.asked = false
    this.pro.recorded()
    this.pro.heard(text)
  }
  sentOf(t: string) { return this.frames.filter((frame) => frame.t === t) }
}

function deskOf(over: Partial<Pick<ChiefDeskDeps, 'voice'>> = {}) {
  const lines: ChiefLine[] = []
  const states: Array<{ pro: boolean; quiet: boolean }> = []
  const heard = { open: true }
  const stopped = vi.fn()
  const levels = new Map<string, number>()
  /** The record of quiet that every computer of the person's shares (chief/shared/share.ts), as this one holds it. */
  const quiet = { is: false }
  const deps = {
    lines: { isOpen: () => heard.open, pro: (state: { pro: boolean; quiet: boolean }) => { states.push(state) }, tell: (line: ChiefLine) => { if (heard.open) lines.push(line); return heard.open } },
    voice: vi.fn(async (): Promise<VoiceAccess | null> => voiceOf()),
    start: vi.fn<ChiefDeskDeps['start']>(() => ({ stop: stopped })),
    connected: vi.fn(),
    asked: vi.fn(),
    left: vi.fn(),
    wakeDisplay: vi.fn(),
    face: { isSignedIn: vi.fn(() => true), isShown: vi.fn(() => true), came: vi.fn(), refused: vi.fn() },
    notes: { keep: vi.fn<ChiefDeskDeps['notes']['keep']>(), take: vi.fn<ChiefDeskDeps['notes']['take']>(() => []) },
    look: vi.fn(async () => {}),
    soon: vi.fn(),
    here: vi.fn<() => void>(),
    talking: vi.fn<(is: boolean) => void>(),
    mayBegin: vi.fn<() => boolean>(() => true),
    volumes: { of: (pro: string) => levels.get(pro) ?? 10, set: (pro: string, level: number) => { levels.set(pro, level); desk.volumeHeard(pro) } },
    quiet: {
      isQuiet: () => quiet.is,
      told: vi.fn((_until: string) => { quiet.is = true; desk.quieted() }),
    },
    ...over,
  }
  const desk: ChiefDesk = new ChiefDesk(deps)
  const plug = (asleep = false): FakePro => {
    const fake = new FakePro()
    fake.port.asleep = asleep
    fake.pro = desk.connect(fake.port)
    return fake
  }
  /** As another computer set it, or ended it. */
  const setQuiet = (is: boolean): void => { quiet.is = is; desk.quieted() }
  return { desk, deps, lines, states, heard, stopped, plug, setQuiet, noted: () => (lines.findLast((line) => 'heard' in line) as { heard: { id: string } }).heard.id }
}
const clip = (over: Partial<ChiefClip> = {}): ChiefClip => ({ id: 7, text: 'The beta is ready.', ...over })
const said = (lines: ChiefLine[]) => lines.filter((line) => 'said' in line)
const rows = (n: number): ChiefRow[] => Array.from({ length: n }, (_, i) => ({ id: `d${i + 1}`, topic: `Topic ${i + 1}`, agent: 'api' }))
/** What a Pro is told of so many, where one frame holds them. */
const shown = (n: number) => [{ t: 'chief.list', total: n, at: 0, items: rows(n) }]
/** The loudest a Pro's power is known to take, until the person asks for less. */
const VOLUME = { t: 'chief.control', op: 'volume', volume: 60 }

describe('a Pro whose port gives too little for a voice', () => {
  const MUTE = { pro: false, quiet: false, isMute: true }
  it('is said nothing to, by him or in answer, until it gives enough; and the log has it once', async () => {
    const { desk, states, plug, noted } = deskOf(), pro = plug()
    pro.pro.mute(true); pro.pro.mute(true)
    expect([desk.begin(clip()), pro.frames, states.at(-1)]).toEqual([false, [], MUTE])
    pro.note('open it')
    expect(desk.say(clip({ id: 8, answers: noted() }))).toBe(false)
    pro.pro.mute(false)
    expect([states.at(-1), pro.logged.filter((line) => /voice/.test(line)).length]).toEqual([{ pro: true, quiet: false, device: pro.pro.its }, 2])
    expect(desk.say(clip({ id: 9, answers: noted() }))).toBe(true)
  })
  it('and where nothing can be said to what they said, the talk is over: no microphone opens', async () => {
    const { desk, lines, plug } = deskOf(), pro = plug()
    pro.control('talk'); pro.note('open it'); pro.pro.mute(true); pro.frames.length = 0
    desk.end(true)
    expect([pro.frames.map(({ t }) => t), lines.at(-1)]).toEqual([['chief.over'], { over: 'lost' }])
  })
  const begun = async () => {
    const all = deskOf(), pro = all.plug()
    pro.plays = false
    expect(all.desk.say(clip())).toBe(true)
    await vi.waitFor(() => expect(all.lines.some((line) => 'speaks' in line)).toBe(true))
    return { ...all, pro }
  }
  it('a clip that broke off is told to have failed as the port is known to be weak', async () => {
    const { lines, pro } = await begun()
    pro.say({ t: 'chief.played', id: 7, ok: false }); pro.pro.mute(true)
    expect(lines.slice(-2)).toEqual([{ said: { id: 7, ok: false } }, { failed: { id: 7 } }])
  })
  it('nor is a talk that the Pro ends behind a clip that never sounded one that ended with a goodbye', async () => {
    const { lines, pro } = await begun()
    pro.say({ t: 'chief.played', id: 7, ok: false }); pro.control('over', { by: 'end' })
    expect(lines.slice(-3)).toEqual([{ said: { id: 7, ok: false } }, { failed: { id: 7, isSilent: true } }, { over: 'lost' }])
  })
  it.each([['stop', undefined], ['over', 'tap']])('one that they ended themselves did not fail: %s %s', async (op, by) => {
    const { lines, pro } = await begun()
    pro.say({ t: 'chief.played', id: 7, ok: false }); pro.control(op, { by }); pro.pro.mute(true)
    expect(lines.filter((line) => 'failed' in line)).toEqual([])
  })
})

describe('a Pro that says hello', () => {
  it('is told this computer has Chief, then how loud it speaks, what waits and Live\'s order, after every welcome', async () => {
    const { desk, plug } = deskOf()
    desk.list(rows(2))
    desk.keys(['a2', 'a1'])
    const pro = plug()
    await pro.pro.ready()
    const told = [VOLUME, { t: 'chief.ready', overs: true }, ...shown(2), { t: 'chief.keys', ids: ['a2', 'a1'] }]
    expect(pro.frames).toEqual(told)
    await pro.pro.ready()
    expect(pro.frames).toEqual([...told, ...told])
  })

  it('is told nothing of Chief until its process is there, that it went, and that it is back', async () => {
    const { desk, heard, plug } = deskOf()
    desk.list(rows(2))
    heard.open = false
    const pro = plug()
    await pro.pro.ready()
    desk.list(rows(3))
    desk.keys(['a1'])
    expect(pro.frames).toEqual([])
    heard.open = true
    desk.came()
    await settled()
    expect(pro.frames.splice(0)).toEqual([VOLUME, { t: 'chief.ready', overs: true }, ...shown(3), { t: 'chief.keys', ids: ['a1'] }])
    heard.open = false
    desk.went()
    await pro.pro.ready()
    desk.list(rows(5))
    desk.talked('a2')
    expect(pro.frames.splice(0)).toEqual([{ t: 'chief.gone' }])
    heard.open = true
    desk.came()
    await settled()
    expect(pro.frames).toEqual([VOLUME, { t: 'chief.ready', overs: true }, ...shown(5), { t: 'chief.keys', ids: ['a2', 'a1'] }])
  })

  // The first Pro of a computer is what starts Chief there: plugged in a second before that, its first words were heard 0.8 s late.
  it('has the stream of its first recording open as Chief\'s process comes, not only where that was there as it was plugged in', () => {
    const { desk, heard, plug } = deskOf()
    heard.open = false
    const pro = plug()
    expect(pro.opens).toBe(0)
    heard.open = true
    desk.came()
    expect(pro.opens).toBe(1)
  })

  // Of 45 recordings in a day whose stream was not open yet, 28 came as nothing was said between two (2026-12-31).
  it('and that of the next one as they are listened to on, with nothing said between', () => {
    const { desk, plug } = deskOf(), pro = plug()
    pro.control('talk')
    pro.pro.begun(); pro.pro.recorded(true)
    const before = pro.opens
    pro.pro.listensOn()
    expect(pro.opens).toBe(before + 1)
    pro.pro.begun(); pro.pro.recorded(true); pro.pro.heard('Well.', 20)
    const then = pro.opens
    desk.end()
    expect([pro.frames.at(-1), pro.opens]).toEqual([{ t: 'chief.end' }, then + 1])
    // They tapped: the talk ends behind it, and no microphone opens.
    pro.pro.begun(); pro.pro.recorded(true); pro.control('last'); pro.pro.heard('Fine.', 20)
    const shut = pro.opens
    desk.end()
    expect(pro.opens).toBe(shut)
    // Nothing is over that was not begun.
    desk.end()
    expect(pro.opens).toBe(shut)
  })

  // Harness ends on purpose (an update, a restart, a quit): each Pro is told at once, and does not open its microphone for nobody for the
  // 15 s it takes to find out by itself (chief-firmware.md, point 4).
  it('Harness ending tells each Pro that Chief is gone, as it closes them', async () => {
    const { desk, plug } = deskOf()
    const one = plug(), two = plug()
    await Promise.all([one.pro.ready(), two.pro.ready()])
    one.frames.length = two.frames.length = 0
    desk.stop()
    await settled()
    expect([one.frames, two.frames]).toEqual([[{ t: 'chief.gone' }], [{ t: 'chief.gone' }]])
  })

  it('Chief going ends what it was saying and what it was asked', async () => {
    const { desk, lines, noted, plug } = deskOf({ voice: async () => voiceOf(10) })
    const pro = plug()
    pro.ack = () => {}
    pro.note('Yes?')
    desk.say(clip({ answers: noted() }))
    await settled()
    desk.went()
    await pass(60_000)
    expect(pro.starts).toEqual([0])
    expect(pro.frames.slice(-1)).toEqual([{ t: 'chief.gone' }])
    expect(said(lines)).toEqual([{ said: { id: 7, ok: false } }])
    expect(pro.logged.join()).not.toContain('no answer')
  })

  it('starts Chief\'s process once, however many come and go, and the devices\' stop ends it', () => {
    const { desk, deps, plug, stopped } = deskOf()
    expect(deps.start).not.toHaveBeenCalled()
    const one = plug()
    plug()
    one.pro.close()
    expect(deps.start).toHaveBeenCalledOnce()
    expect(stopped).not.toHaveBeenCalled()
    desk.stop()
    desk.stop()
    expect(stopped).toHaveBeenCalledOnce()
    // Each Pro's hello is told: the Chief that thinks is the one whose Pro came last.
    expect(deps.connected).toHaveBeenCalledTimes(2)
  })

  it('starts Listen alone for a remote Pro and upgrades it when a local Pro arrives', () => {
    const { desk, deps, plug, stopped } = deskOf()
    const mode = vi.fn()
    deps.start.mockReturnValue({ stop: stopped, mode })
    desk.run(true)
    expect(deps.start).toHaveBeenCalledWith(true)
    plug()
    expect(mode).toHaveBeenCalledWith(false)
    expect(deps.start).toHaveBeenCalledOnce()
    expect(stopped).not.toHaveBeenCalled()
    desk.stop()
  })

  it('rests after its week with no Pro: Chief\'s process stops, never while a Pro is here, and the next Pro starts it', () => {
    const { desk, deps, plug, stopped } = deskOf()
    const one = plug()
    desk.rest()
    expect(stopped).not.toHaveBeenCalled()
    one.pro.close()
    desk.rest()
    expect(stopped).toHaveBeenCalledOnce()
    plug()
    expect(deps.start).toHaveBeenCalledTimes(2)
  })

  it('has Chief\'s process stopped while what it kept is deleted, and starts it again: also for a Pro that came meanwhile, also when that failed', async () => {
    const { desk, deps, plug, stopped } = deskOf()
    await desk.without(async () => {})
    expect(deps.start).not.toHaveBeenCalled()
    await desk.without(async () => { plug(); expect(deps.start).not.toHaveBeenCalled() })
    expect(deps.start).toHaveBeenCalledTimes(1)
    await expect(desk.without(async () => {
      expect(stopped).toHaveBeenCalledTimes(1)
      plug()
      throw new Error('a file is held')
    })).rejects.toThrow('a file is held')
    expect(deps.start).toHaveBeenCalledTimes(2)
    // Two at once: it is down until both are over.
    let first = (): void => {}
    const one = desk.without(() => new Promise<void>((done) => { first = done })), two = desk.without(async () => 'done')
    expect(await two).toBe('done')
    expect(deps.start).toHaveBeenCalledTimes(2)
    first()
    await one
    expect(deps.start).toHaveBeenCalledTimes(3)
    // The devices stopped meanwhile: it stays down.
    await desk.without(async () => { desk.stop() })
    expect(deps.start).toHaveBeenCalledTimes(3)
  })

  it('tells Chief which Pro is next when a person touches another one', () => {
    const { states, plug, desk } = deskOf()
    const one = plug(), two = new FakePro()
    two.port.mac = 'pro-2'
    two.pro = desk.connect(two.port)
    expect(states.at(-1)).toMatchObject({ device: two.pro.its })
    one.control('talk')
    expect(states.at(-1)).toMatchObject({ device: one.pro.its })
  })

  it('tells Chief of a local sleeping Pro, also after a stream opens, without waking it', () => {
    const { desk, plug, lines, states, heard } = deskOf()
    desk.roundAsks()
    expect(lines).toEqual([])
    const sleeping = plug(true)
    expect(states.at(-1)).toEqual({ pro: false, quiet: false })
    expect(lines).toContainEqual({ localPro: true })
    lines.length = 0
    heard.open = false
    plug(true)
    heard.open = true
    desk.came()
    expect(lines).toContainEqual({ localPro: true })
    expect(sleeping.pro.isAwake).toBe(false)
  })

  it('Chief hears whether one is awake, and whether it is to be quiet', () => {
    const { states, plug, setQuiet } = deskOf()
    const one = plug()
    const two = plug()
    setQuiet(true)
    two.pro.sleep(true)
    one.pro.sleep(true)
    two.pro.sleep(false)
    setQuiet(false)
    two.pro.close()
    const awake = (pro: FakePro, quiet: boolean) => ({ pro: true, quiet, device: pro.pro.its })
    expect(states).toEqual([
      awake(one, false), awake(two, false), awake(two, true), awake(one, true),
      { pro: false, quiet: true }, awake(two, true), awake(two, false), { pro: false, quiet: false },
    ])
  })

  // Quiet is the person's, not a Pro's: asked or ended at another computer while none is awake here, Chief here knows it all the same.
  it('quiet set and ended at another computer reaches Chief with no Pro awake here', () => {
    const { states, setQuiet } = deskOf()
    setQuiet(true)
    expect(states.at(-1)).toEqual({ pro: false, quiet: true })
    setQuiet(false)
    expect(states.at(-1)).toEqual({ pro: false, quiet: false })
  })

  it('a Pro that starts again is as the record says, whatever it says of itself', async () => {
    const { states, plug, setQuiet } = deskOf()
    const pro = plug()
    setQuiet(true)
    await pro.pro.ready()
    pro.control('voice')
    await pass(10_000)
    expect(states.at(-1)).toEqual({ pro: true, quiet: true, device: pro.pro.its })
    setQuiet(false)
    await pro.pro.ready()
    pro.control('quiet')
    await pass(10_000)
    expect(states.at(-1)).toEqual({ pro: true, quiet: false, device: pro.pro.its })
  })
})

// Harness was back within the 15 s in which the Pro greets once: it still thought that Chief was there, a tap was answered by nobody, and
// every list went into the middle of that talk.
describe('a Pro that greets a Harness that has just started', () => {
  it('hears that no talk is on, before Chief is there for it; where Chief is not there yet, that', async () => {
    const { desk, heard, plug } = deskOf()
    const pro = plug()
    pro.pro.greeted()
    await pro.pro.ready()
    expect(pro.frames.slice(0, 3)).toEqual([{ t: 'chief.over' }, VOLUME, { t: 'chief.ready', overs: true }])
    heard.open = false
    const early = plug()
    early.pro.greeted()
    await early.pro.ready()
    expect(early.frames).toEqual([{ t: 'chief.gone' }])
    heard.open = true
    desk.came()
    await settled()
    expect(early.frames.slice(0, 3)).toEqual([{ t: 'chief.gone' }, VOLUME, { t: 'chief.ready', overs: true }])
  })
})

describe('what Chief shows', () => {
  // Beside others each row was one word, "Private", until it was tapped, and had no pick (2026-12-31).
  it('a row about money or a person has its topic and what Chief would do on every Pro, tapped or not', async () => {
    const { desk, plug } = deskOf()
    const pros = [plug(), plug()], open: ChiefRow[] = [{ id: 'd1', topic: 'Refund 340 to Mary', agent: 'Shop', pick: 'Pay it' }, { id: 'd2', topic: 'Lương của Hà', agent: 'Shop', pick: 'Giữ như cũ' }]
    const shows = (): unknown[] => pros.map((pro) => pro.sentOf('chief.list').at(-1)?.items)
    desk.list(open, 'advice')
    await settled()
    expect(shows()).toEqual([open, open])
    pros[0]!.control('next')
    await settled()
    pros[0]!.control('over', { by: 'end' })
    await settled()
    expect(shows()).toEqual([open, open])
  })
  it('the decisions and Live\'s order go to every Pro, within what one holds, and as a frame does', async () => {
    const { desk, plug } = deskOf()
    const pros = [plug(), plug()]
    desk.list(rows(60))
    desk.keys(Array.from({ length: 120 }, (_, i) => `a${i}`))
    await settled()
    for (const pro of pros) {
      const pages = pro.sentOf('chief.list') as unknown as Array<{ total: number; at: number; items: ChiefRow[] }>
      expect(pages.map(({ total, at, items }) => [total, at, items.length])).toEqual([[49, 0, 12], [49, 12, 12], [49, 24, 12], [49, 36, 12], [49, 48, 1]])
      expect(pages.flatMap(({ items }) => items)).toEqual(rows(49))
      expect((pro.sentOf('chief.keys')[0]!.ids as string[])).toHaveLength(100)
    }
    desk.list([])
    await settled()
    expect(pros[0]!.frames.slice(-1)).toEqual(shown(0))
  })

  it('a row is one line, cut at a word to what it holds, with since when it waits, and by when where it is urgent', async () => {
    const { desk, plug } = deskOf()
    const pro = plug()
    desk.list([{ id: 'd1', topic: 'Giá của  cái ghế\nở châu Âu và ở Mỹ cho năm sau', agent: 'a'.repeat(90), engine: 'claude', since: 1_798_000_000, urgent: 'by 18:00' }, { id: 'd2', topic: 'Phone prices', agent: 'desk plants', urgent: 'by 9:00 tomorrow' }])
    await settled()
    const items = pro.sentOf('chief.list')[0]!.items as ChiefRow[]
    expect(items).toEqual([{ id: 'd1', topic: 'Giá của cái ghế ở châu Âu và ở…', agent: expect.stringMatching(/^by 18:00 · a+…$/), engine: 'claude', since: 1_798_000_000, urgent: true }, { id: 'd2', topic: 'Phone prices', agent: 'by 9:00 tomorrow · desk plants', urgent: true }])
    for (const text of Object.values(items[0]!)) expect(Buffer.byteLength(String(text))).toBeLessThanOrEqual(48)
  })

  it('the icon of a row goes with it', async () => {
    const { desk, plug } = deskOf()
    const pro = plug()
    desk.list([{ id: 'd1', topic: 'Old photos', agent: 'desk plants', icon: 'care' }, { id: 'd2', topic: 'Shop page', agent: 'desk plants', icon: 'ship' }, { id: 'd3', topic: 'Phone prices', agent: 'desk plants' }])
    await settled()
    expect((pro.sentOf('chief.list')[0]!.items as ChiefRow[]).map((row) => row.icon)).toEqual(['care', 'ship', undefined])
  })

  it('what Chief would take is on its row, and the mode on each frame, with nothing open too', async () => {
    const { desk, plug } = deskOf()
    const pro = plug(), open = rows(13).map((row, i) => (i ? row : { ...row, pick: 'Giữ cái cũ' }))
    desk.list(open, 'advice')
    await settled()
    expect(pro.sentOf('chief.list')).toEqual([{ t: 'chief.list', total: 13, at: 0, items: open.slice(0, 12), mode: 'advice' }, { t: 'chief.list', total: 13, at: 12, items: open.slice(12), mode: 'advice' }])
    desk.list([], 'ask')
    await settled()
    expect(pro.frames.at(-1)).toEqual({ t: 'chief.list', total: 0, at: 0, items: [], mode: 'ask' })
    // One that comes later is told what stands.
    const other = plug()
    void other.pro.list()
    await settled()
    expect(other.sentOf('chief.list').at(-1)).toMatchObject({ mode: 'ask' })
  })

  // A Pro draws a list once its last page has come.
  it('of two lists on end only the newer is sent to its end', async () => {
    const { desk, plug } = deskOf()
    const pro = plug()
    desk.list(rows(30))
    desk.list(rows(2))
    await settled()
    expect(pro.sentOf('chief.list').map(({ total, at }) => [total, at])).toEqual([[30, 0], [2, 0]])
    expect(pro.frames.slice(-1)).toEqual(shown(2))
  })

  it('an agent spoken to from the Pro is first at once, and once', () => {
    const { desk, plug } = deskOf()
    const pro = plug()
    desk.keys(['a1', 'a2', 'a3'])
    desk.talked('a3')
    desk.talked('a3')
    desk.talked('new')
    expect(pro.sentOf('chief.keys').map(({ ids }) => ids)).toEqual([['a1', 'a2', 'a3'], ['a3', 'a1', 'a2'], ['new', 'a3', 'a1', 'a2']])
  })

  it('how loud it speaks is the Pro\'s they spoke to, and is told again as it starts again', async () => {
    const { desk, plug } = deskOf()
    expect(desk.volume()).toBeUndefined()
    expect(desk.volume(9)).toBeUndefined()
    const one = plug(), two = plug()
    two.port.mac = 'pro-2'
    expect(desk.volume()).toBe(10)
    expect([one.frames, two.frames]).toEqual([[], []])
    two.note('Not so loud.')
    expect(desk.volume(8)).toBe(8)
    expect([one.sentOf('chief.control'), two.sentOf('chief.control')]).toEqual([[], [{ ...VOLUME, volume: 54 }]])
    await two.pro.ready()
    await one.pro.ready()
    expect([one, two].map((pro) => pro.sentOf('chief.control').at(-1))).toEqual([VOLUME, { ...VOLUME, volume: 54 }])
    // Asked for by nobody's voice, it is each one's.
    desk.end()
    expect(desk.volume(1)).toBe(1)
    expect([one, two].map((pro) => pro.sentOf('chief.control').at(-1))).toEqual([{ ...VOLUME, volume: 33 }, { ...VOLUME, volume: 33 }])
  })

  it('another loudness asked for at another computer is told to a Pro that is here', async () => {
    const { desk, heard, plug, deps } = deskOf(), pro = plug()
    await pro.pro.ready()
    const told = () => pro.sentOf('chief.control').length, before = told()
    deps.volumes.set(pro.pro.its, 5)
    await settled()
    expect(told()).toBe(before + 1)
    expect(pro.sentOf('chief.control').at(-1)).toMatchObject({ op: 'volume', volume: 45 })
    // With no Chief there it is told as Chief comes.
    heard.open = false
    desk.volumeHeard(pro.pro.its)
    await settled()
    expect(told()).toBe(before + 1)
  })

  it('is not told it again before a clip: a Pro that turned itself down to keep its power stays so', async () => {
    const { desk, plug } = deskOf()
    const pro = plug()
    expect(desk.say(clip())).toBe(true)
    await settled()
    expect(pro.frames).toEqual([{ t: 'chief.say', id: 7, answer: false, ends: false }])
  })

  it('the green light says which decision they answered, where they answered one', () => {
    const { desk, plug } = deskOf()
    const pro = plug()
    desk.sent()
    desk.sent('d1')
    expect(pro.frames).toEqual([{ t: 'chief.sent' }, { t: 'chief.sent', id: 'd1' }])
  })
})

// LIVE is voice notes (docs/live-talk.md): a press records or plays, and nothing opens a microphone or speaks by itself.
describe('voice notes', () => {
  const lineOf = () => {
    const all = deskOf(), pro = all.plug()
    pro.port.lines = true
    pro.control('screen', { screen: 'live' })
    all.lines.length = pro.frames.length = 0
    return { ...all, pro }
  }
  const its = (over: Partial<ChiefClip> = {}): ChiefClip => clip({ text: 'The page is there.', to: 'site', voice: 'AEW6JTgnyoPaoB9zlK3S', ends: true, ...over })
  const heardOf = (lines: ChiefLine[]) => lines.flatMap((line) => 'heard' in line ? [line.heard] : [])
  const told = (pro: FakePro) => pro.sentOf('chief.heard')
  /** They press the key of [to], and it records. */
  const records = (pro: FakePro, to = 'site'): object | null => { pro.pro.here(); pro.pro.begun(to); pro.talks = 'agent'; return pro.pro.current }
  /** More of it is made out, at [second]. */
  const says = (pro: FakePro, text: string, second: number): void => { pro.words = { text, behindMs: 200, listenedMs: second * 1_000, isFinal: false, unsure: [] }; pro.pro.listened() }
  /** It is over, and its words are there. */
  const ends = (pro: FakePro, note: object | null, text: string, { isByTime = false, loud, spokenMs = 2_000, isHeard = true }: { isByTime?: boolean; loud?: number; spokenMs?: number; isHeard?: boolean } = {}): void => {
    pro.pro.recorded(isHeard, isByTime); pro.talks = undefined
    pro.pro.noteSaid(note, text, { ms: 300, loud, spokenMs, isHeard })
  }

  it('are told to a Pro that has them, with which keys are green, and to no other', async () => {
    const { desk, plug } = deskOf()
    const [old, pro] = [plug(), plug()]
    pro.port.lines = true
    for (const one of [old, pro]) await one.pro.ready()
    expect(pro.sentOf('chief.ready')).toEqual([{ t: 'chief.ready', overs: true, lines: true }])
    // None is green any more, whatever the Pro still shows.
    expect(pro.sentOf('chief.news')).toEqual([{ t: 'chief.news', ids: [] }])
    desk.news(['site', 'docs'])
    await settled()
    expect(pro.frames.at(-1)).toEqual({ t: 'chief.news', ids: ['site', 'docs'] })
    expect(old.sentOf('chief.ready')).toEqual([{ t: 'chief.ready', overs: true }])
    expect(old.sentOf('chief.news')).toEqual([])
    desk.news([])
    await settled()
    expect(pro.frames.at(-1)).toEqual({ t: 'chief.news', ids: [] })
  })
  it('Chief begins nothing while they are on LIVE and at it, and does once they were not for ten minutes', async () => {
    const { desk, pro } = lineOf()
    pro.pro.here()
    expect(desk.say(clip({ id: 21 }))).toBe(false)
    await pass(9 * 60_000)
    pro.pro.here()
    await pass(9 * 60_000)
    expect(desk.say(clip({ id: 22 }))).toBe(false)
    await pass(61_000)
    expect(desk.say(clip({ id: 23 }))).toBe(true)
    await settled()
    pro.control('over', { by: 'silence' })
    pro.control('screen', { screen: 'decisions' })
    expect(desk.say(clip({ id: 24 }))).toBe(true)
  })
  it('a night that the computer slept through is one: they touched LIVE in the evening, and he says good morning', () => {
    const { desk, pro } = lineOf()
    pro.pro.here()
    expect(desk.say(clip({ id: 25 }))).toBe(false)
    // Its timers, and the clock that they go by, stood still.
    vi.setSystemTime(Date.now() + 9 * 60 * 60_000)
    expect(desk.say(clip({ id: 26 }))).toBe(true)
  })
  it('that it shows LIVE as it is greeted is no touch: Chief says good morning to a Pro that was left there', async () => {
    const all = deskOf(), pro = all.plug()
    pro.port.lines = true
    pro.control('screen', { screen: 'live' })
    expect(all.deps.here).not.toHaveBeenCalled()
    await pro.pro.ready()
    pro.control('screen', { screen: 'live' })
    expect(all.deps.here).not.toHaveBeenCalled()
    expect(all.desk.say(clip({ id: 31 }))).toBe(true)
    await settled()
    pro.control('over', { by: 'silence' })
    // They went there themselves.
    pro.control('screen', { screen: 'light' })
    pro.control('screen', { screen: 'live' })
    expect(all.deps.here).toHaveBeenCalledTimes(2)
    expect(all.desk.say(clip({ id: 32 }))).toBe(false)
  })

  it('a note: its pane comes up, each word of theirs is told and nothing that ends it, and it goes to that agent, word for word', async () => {
    const { desk, lines, pro } = lineOf()
    const note = records(pro)
    expect([pro.focused, lines, pro.pro.talks]).toEqual([['site'], [{ touch: 'talk', to: 'site' }], false])
    says(pro, 'Make it', 1)
    // They look for the word, for as long as that takes.
    await pass(15_000)
    says(pro, 'Make it', 16)
    says(pro, 'Make it blue.', 17)
    await pass(8_000)
    expect(pro.frames).toEqual([{ t: 'chief.heard' }, { t: 'chief.heard' }])
    pro.frames.length = 0
    ends(pro, note, 'Make it blue.')
    expect(heardOf(lines)).toEqual([{ id: expect.any(String), text: 'Make it blue.', ms: 300, to: 'site' }])
    // It stands first at once, and nothing else answers it.
    expect(desk.order).toEqual(['site'])
    desk.sent(undefined)
    await pass(30_000)
    expect(pro.frames).toEqual([{ t: 'chief.keys', ids: ['site'] }])
    expect(lines).toHaveLength(3)
  })
  it('one goes to the agent it was recorded for, whatever is pressed meanwhile', () => {
    const { lines, pro } = lineOf(), first = records(pro)
    pro.pro.recorded(true)
    const second = records(pro, 'docs')
    pro.pro.noteSaid(first, 'Make it blue.', { ms: 900, spokenMs: 2_000, isHeard: true })
    ends(pro, second, 'And print it.')
    expect(heardOf(lines).map(({ to, text }) => [to, text])).toEqual([['site', 'Make it blue.'], ['docs', 'And print it.']])
  })
  it.each(['Make it blue.', 'Make it blue, please, and print it.', ''])('one goes once: broken off, its agent has what was made out until then, and nothing of it that comes later: "%s"', (later) => {
    const { lines, pro } = lineOf(), note = records(pro)
    says(pro, 'Make it blue', 2)
    pro.pro.dropped()
    pro.talks = undefined
    for (let n = 0; n < 2; n++) pro.pro.noteSaid(note, later, { ms: 300, spokenMs: 2_000, isHeard: true })
    expect(heardOf(lines).map(({ to, text }) => [to, text])).toEqual([['site', 'Make it blue…']])
    // The very same words in a note of their own go again.
    ends(pro, records(pro), 'Make it blue.')
    expect(heardOf(lines).map(({ text }) => text)).toEqual(['Make it blue…', 'Make it blue.'])
  })
  it('one that nobody ended goes where a word of it was as near as theirs, which their earlier notes tell; one that they ended goes always', () => {
    const { lines, pro } = lineOf()
    ends(pro, records(pro), 'Make it blue.', { loud: -20 })
    // A colleague far off, all the time.
    pro.loud = -30
    pro.frames.length = 0
    let note = records(pro)
    says(pro, 'See you at lunch.', 2)
    expect(told(pro)).toEqual([])
    ends(pro, note, 'See you at lunch.', { isByTime: true, loud: -30 })
    expect(heardOf(lines)).toHaveLength(1)
    // They, once, and then that colleague.
    pro.loud = -21; note = records(pro)
    says(pro, 'Open it.', 2)
    expect(told(pro)).toHaveLength(1)
    pro.isNear = false
    says(pro, 'Open it. See you at lunch.', 9)
    expect(told(pro)).toHaveLength(1)
    pro.isNear = true
    ends(pro, note, 'Open it. See you at lunch.', { isByTime: true, loud: -21 })
    expect(heardOf(lines)).toHaveLength(2)
    // However low they spoke.
    ends(pro, records(pro), 'And close it.', { loud: -34 })
    expect(heardOf(lines)).toHaveLength(3)
  })
  it.each([
    ['somebody spoke long enough', {}, [{ id: expect.any(String), text: '', ms: 300, to: 'site' }]], ['it was a press by mistake', { spokenMs: 300 }, []], ['nobody was heard', { isHeard: false }, []],
  ] as const)('one of which no word was made out is told where %s', (_, how, expected) => {
    const { lines, pro } = lineOf()
    ends(pro, records(pro), '', how)
    expect(heardOf(lines)).toEqual(expected)
  })
  it('one that is over while Chief\'s process is not there waits for it, and goes once', async () => {
    const { desk, heard, lines, pro } = lineOf()
    const note = records(pro)
    heard.open = false
    ends(pro, note, 'Make it blue.')
    expect(heardOf(lines)).toEqual([])
    await pass(4_000)
    heard.open = true
    for (const _ of [1, 2]) desk.came()
    // It says how long ago that was: what its agent asks since is not answered by it.
    expect(heardOf(lines)).toEqual([{ id: expect.any(String), text: 'Make it blue.', ms: 4_300, to: 'site' }])
  })
  it('how loud they are is what they mostly are: one soft note, or one shout, changes nothing of who is near', () => {
    for (const odd of [-34, -8]) {
      const { lines, pro } = lineOf()
      for (const loud of [-20, -20, -21, odd]) ends(pro, records(pro), 'Yes.', { loud })
      const had = heardOf(lines).length
      /** Whether what is heard at [loud] is told to the Pro as near, and goes where nobody ended it. */
      const isNear = (loud: number): boolean[] => {
        pro.loud = loud; pro.frames.length = 0
        const note = records(pro); says(pro, 'See you at lunch.', 2)
        const isTold = told(pro).length > 0, before = heardOf(lines).length
        ends(pro, note, 'See you at lunch.', { isByTime: true, loud })
        return [isTold, heardOf(lines).length > before]
      }
      expect([had, isNear(-30), isNear(-22)]).toEqual([4, [false, false], [true, true]])
    }
  })
  it('one that nobody ended goes as far as their last word, and not on with what the room said since', () => {
    const { lines, pro } = lineOf(), note = records(pro)
    says(pro, 'Count the pages, please.', 3)
    pro.isNear = false
    says(pro, 'Count the pages, please. Grandma bakes on Sundays.', 9)
    ends(pro, note, 'Count the pages, please. Grandma bakes on Sundays.', { isByTime: true })
    expect(heardOf(lines).map(({ text }) => text)).toEqual(['Count the pages, please.'])
  })
  // What is not the person's own doing never costs them a word (2026-12-31).
  describe('one that breaks off goes as far as it was made out, and its agent sees that the end is missing', () => {
    const texts = (lines: ChiefLine[]) => heardOf(lines).map(({ text }) => text)
    it('as another app takes the microphone: the Pro ends it, as one that nobody ended', async () => {
      const { desk, lines, pro } = lineOf(), note = records(pro)
      says(pro, 'Count the pages.', 3)
      pro.frames.length = 0
      desk.ends(); desk.ends()
      expect(pro.frames).toEqual([{ t: 'chief.over' }])
      ends(pro, note, 'Count the pages.', { isByTime: true })
      expect(texts(lines)).toEqual(['Count the pages…'])
    })
    it('as the cable is pulled', () => {
      const { lines, pro } = lineOf()
      records(pro); says(pro, 'Count the', 3)
      pro.pro.close()
      expect(texts(lines)).toEqual(['Count the…'])
    })
    it('as it is full, after ten minutes', async () => {
      const { lines, pro } = lineOf(), note = records(pro)
      await pass(600_000)
      says(pro, 'Count the pages and', 600)
      ends(pro, note, 'Count the pages and', { isByTime: true })
      expect(texts(lines)).toEqual(['Count the pages and…'])
    })
    it('as Harness ends: the one that starts next tells Chief of it', async () => {
      const { desk, deps, lines, pro } = lineOf()
      records(pro); says(pro, 'Count the', 3)
      desk.stop()
      expect(texts(lines)).toEqual([])
      const [[kept]] = vi.mocked(deps.notes.keep).mock.calls
      expect(kept).toEqual([{ note: { id: expect.any(String), text: 'Count the…', to: 'site', isLeft: true }, endedAt: expect.any(Number) }])
      const next = lineOf()
      vi.mocked(next.deps.notes.take).mockReturnValueOnce([...kept!])
      next.desk.came()
      expect(texts(next.lines)).toEqual(['Count the…'])
    })
  })
  it('one that they throw away is none, and the cable is free again', () => {
    const { lines, pro } = lineOf()
    records(pro); says(pro, 'Count the', 3)
    const { overs } = pro
    pro.pro.dropped(true)
    expect([heardOf(lines), pro.pro.hasCable, pro.pro.current]).toEqual([[], false, null])
    expect(overs).toBe(0)
  })
  it('ends a talk with Chief, who says nothing into it', async () => {
    const { desk, lines, pro } = lineOf()
    pro.control('talk')
    records(pro)
    expect(lines).toEqual([{ touch: 'talk' }, { over: 'tap' }, { touch: 'talk', to: 'site' }])
    expect(desk.say(clip({ id: 41 }))).toBe(false)
    expect(desk.say(its({ id: 42 }))).toBe(false)
  })

  it('a green key: its clip plays in the voice of its agent, and nothing opens behind it', async () => {
    const { deps, desk, lines, pro } = lineOf(), as: Array<string | undefined> = []
    vi.mocked(deps.voice).mockImplementation(async () => ({ speak: (text, signal, voice) => { as.push(voice); return voiceOf().speak(text, signal) } }))
    pro.control('next', { decision: undefined, to: 'site' })
    expect([lines, pro.focused]).toEqual([[{ touch: 'next', to: 'site' }], ['site']])
    expect(desk.say(its({ id: 8 }))).toBe(true)
    await settled()
    expect(pro.sentOf('chief.say')).toEqual([{ t: 'chief.say', id: 8, answer: false, to: 'site', ends: true }])
    expect([as, pro.opens, pro.pro.talks]).toEqual([['AEW6JTgnyoPaoB9zlK3S'], 0, false])
    expect(lines.slice(1)).toEqual([{ speaks: expect.objectContaining({ id: 8 }) }, { said: { id: 8, ok: true } }])
    // They have heard it, and that is the last they had to do with anybody.
    expect(desk.order).toEqual(['site'])
    // One press, one clip.
    expect(desk.say(its({ id: 9 }))).toBe(false)
  })
  it('nobody says anything there that was not asked for', () => {
    const { desk, pro } = lineOf()
    expect(desk.say(its({ id: 12 }))).toBe(false)
    pro.control('next', { decision: undefined, to: 'site' })
    expect(desk.say(its({ id: 13, to: 'docs' }))).toBe(false)
  })
  it('waits ten seconds for its clip, and then for none', async () => {
    const { desk, pro } = lineOf()
    pro.control('next', { decision: undefined, to: 'site' })
    await pass(10_100)
    expect(desk.say(its({ id: 14 }))).toBe(false)
  })
  it.each<[string, (pro: FakePro) => void]>([['they stop it', (pro) => pro.say({ t: 'chief.played', id: 15, ok: false, ms: 900 })], ['they press another key, and that is told first', (pro) => { records(pro, 'docs') }]])('a clip is heard as far as they wanted where %s', async (_, stops) => {
    const { desk, lines, pro } = lineOf()
    pro.plays = false
    pro.control('next', { decision: undefined, to: 'site' })
    desk.say(its({ id: 15 }))
    await settled()
    stops(pro)
    await settled()
    expect(lines.filter((line) => 'said' in line)).toEqual([{ said: { id: 15, ok: true } }])
  })
  it.each<[string, (all: ReturnType<typeof lineOf>) => void]>([['the cable went', ({ pro }) => pro.pro.close()], ['they gave up on it before its voice began', ({ pro }) => { pro.clip = undefined; pro.say({ t: 'chief.ack', id: 16, offset: -1 }) }]])('and is not where %s', async (_, goes) => {
    const all = lineOf(), { desk, lines, pro } = all
    pro.plays = false
    if (goes.length && _ !== 'the cable went') vi.spyOn(pro.port, 'sound').mockResolvedValue()
    pro.control('next', { decision: undefined, to: 'site' })
    desk.say(its({ id: 16 }))
    await settled()
    goes(all)
    await settled()
    expect(lines.filter((line) => 'said' in line)).toEqual([{ said: { id: 16, ok: false } }])
  })

  it('tells which screen they are on, and takes nothing that is no agent and no screen', () => {
    const { lines, pro } = lineOf()
    for (const screen of ['live', 'light', 'decisions', 'phone', 7, undefined]) pro.control('screen', { screen })
    for (const to of ['', 7, null, 'a'.repeat(48)]) pro.control('next', { decision: undefined, to })
    expect(lines).toEqual([{ screen: 'live' }, { screen: 'light' }, { screen: 'decisions' }])
  })
  it('a note that an agent took by itself is told of a Pro with an older image, and of no other', () => {
    const { lines, pro } = lineOf()
    pro.pro.noted('site', 'Make it blue.')
    expect(lines).toEqual([])
    pro.port.lines = undefined
    pro.pro.noted('site', 'Make it blue.')
    expect(lines).toEqual([{ note: { to: 'site', text: 'Make it blue.' } }])
  })
})

describe('what the person does', () => {
  it('each touch is a line, a row\'s with its decision', async () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    pro.control('seen')
    pro.control('nothing')
    pro.control('talk')
    pro.control('nothing')
    pro.control('next', { decision: 'd142-k3f' })
    for (const decision of [undefined, 7, '', 'd'.repeat(25), 'd 1']) pro.control('next', { decision })
    await pass(1_000)
    pro.control('stop')
    pro.control('later')
    pro.say({ t: 'chief.jump' })
    pro.say({ t: 'chief.ack', id: 7, offset: 0 })
    pro.say({ t: 'chief.played', id: 7, ok: true })
    pro.control('over', { by: 'tap' })
    await settled()
    expect(lines).toEqual([{ seen: true }, { touch: 'talk' }, { nothing: true }, { touch: 'next', decision: 'd142-k3f' }, { touch: 'stop' }, { over: 'tap' }])
  })

  it('people who begin to talk near it, or are through, are told as that alone: no sign of them', async () => {
    const { lines, plug } = deskOf(), pro = plug()
    for (const by of ['on', 'off', 'loud', undefined]) pro.control('voices', { by })
    await settled()
    expect(lines).toEqual([{ voices: true }, { voices: false }])
  })

  it('that they are through is heard behind any number of touches: the Pro says it once', async () => {
    const { lines, plug } = deskOf(), pro = plug()
    pro.control('voices', { by: 'on' })
    for (let i = 0; i < 200; i++) pro.control('mode', { mode: 'auto' })
    pro.control('voices', { by: 'off' })
    await settled()
    expect(lines.filter((line) => 'voices' in line)).toEqual([{ voices: true }, { voices: false }])
    expect(lines.length).toBeLessThan(200)
  })

  describe('that people talk near one never holds Chief back once they do not', () => {
    /** What Chief makes of all it is told, in order: no Pro, and nobody talks near one (brain/talk.ts). Its state is told where it is another alone (services/devicesListener.ts). */
    const nearOf = () => {
      const all = deskOf(), { lines } = all.deps, pro = lines.pro.bind(lines), tell = lines.tell.bind(lines)
      let isNear = false, was = JSON.stringify({ pro: false, quiet: false })
      lines.pro = (state) => { pro(state); if (JSON.stringify(state) === was) return; was = JSON.stringify(state); if (!state.pro) isNear = false }
      lines.tell = (line) => { if ('voices' in line) isNear = line.voices; return tell(line) }
      return { ...all, isNear: () => isNear }
    }
    /** The Pro greets every fifteen seconds, is told that Chief is there, and says once more that people talk near it, if they do. */
    const greets = async (pro: FakePro, times: number, isOn: boolean): Promise<void> => {
      for (let i = 0; i < times; i++) { await pass(15_000); await pro.pro.ready(); if (isOn) pro.control('voices', { by: 'on' }) }
    }

    it('it is so for as long as they talk, and no longer', async () => {
      const { plug, isNear } = nearOf(), pro = plug()
      pro.control('voices', { by: 'on' })
      expect(isNear()).toBe(true)
      await greets(pro, 40, true)
      expect(isNear()).toBe(true)
      pro.control('voices', { by: 'off' })
      expect(isNear()).toBe(false)
    })

    it('the log has when that changes, once, and nothing of what was said', async () => {
      const { plug } = nearOf(), pro = plug()
      pro.control('voices', { by: 'on' })
      await greets(pro, 3, true)
      pro.control('voices', { by: 'off' })
      pro.control('voices', { by: 'on' })
      await greets(pro, 4, false)
      expect(pro.logged.filter((line) => /near/.test(line))).toEqual(['chief: voices near it on', 'chief: voices near it off', 'chief: voices near it on', 'chief: voices near it off'])
    })

    it('the word that they are through got lost', async () => {
      const { plug, isNear } = nearOf(), pro = plug()
      pro.control('voices', { by: 'on' })
      await greets(pro, 4, false)
      expect(isNear()).toBe(false)
    })

    it('its cable is pulled', () => {
      const { plug, isNear } = nearOf(), pro = plug()
      pro.control('voices', { by: 'on' })
      pro.pro.close()
      expect(isNear()).toBe(false)
    })

    it('its cable is pulled and another one is there still', () => {
      const { plug, isNear } = nearOf(), one = plug(), two = plug()
      one.control('voices', { by: 'on' })
      one.pro.close()
      expect([isNear(), two.pro.isAwake]).toEqual([false, true])
    })

    it('its cable is pulled as its glass is dark, and it comes back', () => {
      const { plug, isNear } = nearOf(), pro = plug()
      pro.pro.sleep(true)
      pro.control('voices', { by: 'on' })
      pro.pro.close()
      plug()
      expect(isNear()).toBe(false)
    })

    it('it starts again, and they are through', async () => {
      const { plug, isNear } = nearOf(), pro = plug()
      pro.control('voices', { by: 'on' })
      pro.pro.close()
      const again = plug()
      await again.pro.ready()
      expect(isNear()).toBe(false)
    })

    it('they are through near one, and talk near the other still', () => {
      const { plug, isNear } = nearOf(), one = plug(), two = plug()
      one.control('voices', { by: 'on' })
      two.control('voices', { by: 'on' })
      two.control('voices', { by: 'off' })
      expect(isNear()).toBe(true)
      one.control('voices', { by: 'off' })
      expect(isNear()).toBe(false)
    })

    it('its glass goes dark and is lit again while they talk: they do still', () => {
      const { plug, isNear } = nearOf(), pro = plug()
      pro.control('voices', { by: 'on' })
      pro.pro.sleep(true)
      pro.pro.sleep(false)
      expect(isNear()).toBe(true)
    })

    it('Chief starts again while they talk: it knows within the next greeting', async () => {
      const { plug, isNear, heard, deps } = nearOf(), pro = plug()
      pro.control('voices', { by: 'on' })
      heard.open = false
      deps.lines.pro({ pro: false, quiet: false })
      heard.open = true
      await greets(pro, 1, true)
      expect(isNear()).toBe(true)
    })
  })

  it('a tap on the mode is the mode they went to, whatever else is on', async () => {
    const { deps, desk, lines, plug } = deskOf()
    const pro = plug()
    desk.list(rows(2), 'advice')
    pro.control('mode', { mode: 'auto' })
    for (const mode of [undefined, 7, 'next', 'Auto']) pro.control('mode', { mode })
    await settled()
    expect(lines).toEqual([{ mode: 'auto' }])
    expect(deps.here).toHaveBeenCalledOnce()
    // It shows the new one already, and what Chief says next stands.
    expect(pro.sentOf('chief.list')).toHaveLength(1)
  })

  it('a Pro that loops is heard ten times a second', async () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    for (let i = 0; i < 50; i++) pro.control('stop')
    expect(lines).toHaveLength(10)
    await pass(1_000)
    pro.control('stop')
    expect(lines).toHaveLength(11)
  })

  it('a touch on a dark glass lights a locked computer\'s display, and nothing else does', () => {
    const { deps, plug } = deskOf()
    const pro = plug(true)
    pro.control('wakeDisplay')
    expect(deps.wakeDisplay).toHaveBeenCalledOnce()
    pro.pro.sleep(false)
    pro.control('wakeDisplay')
    expect(deps.wakeDisplay).toHaveBeenCalledOnce()
  })

  it('words may follow as they begin to talk, which Chief is told at once, and as they tap a decision', () => {
    const { deps, lines, plug } = deskOf()
    const pro = plug()
    pro.control('talk')
    pro.pro.begun()
    expect(lines).toEqual([{ touch: 'talk' }, { speaking: true }])
    expect(deps.soon).toHaveBeenCalledTimes(1)
    pro.control('next')
    expect(deps.soon).toHaveBeenCalledTimes(2)
    for (const op of ['stop', 'nothing', 'over', 'quiet', 'voice']) pro.control(op)
    expect(deps.soon).toHaveBeenCalledTimes(2)
  })

  it('a microphone that opened for nothing is told so once; words tell it themselves', () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    pro.pro.begun()
    pro.pro.dropped()
    pro.pro.dropped()
    pro.pro.begun()
    pro.note('')
    pro.pro.begun()
    pro.note('Yes.')
    pro.pro.begun()
    pro.pro.close()
    // Its first word was lost: a note to Chief is a talk.
    expect(lines.map((line) => 'heard' in line ? line.heard.text : line)).toEqual([{ touch: 'talk' }, { speaking: true }, { speaking: false }, { speaking: true }, { speaking: false }, '',
      { speaking: true }, 'Yes.', { speaking: true }, { speaking: false }, { over: 'lost' }])
  })

  it('what they say is told with an id of its own each time', () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    pro.note('Yes.')
    pro.note('No.')
    expect(lines).toEqual([{ heard: { id: expect.any(String), text: 'Yes.' } }, { heard: { id: expect.any(String), text: 'No.' } }])
    const [a, b] = lines as Array<{ heard: { id: string } }>
    expect(a!.heard.id).not.toBe(b!.heard.id)
    expect(pro.frames).toEqual([])
  })

  it('a note nobody could make out ends at once, and what is left of their time goes on', async () => {
    const { desk, lines, noted, plug } = deskOf()
    const pro = plug()
    pro.note('')
    expect(lines).toEqual([{ heard: { id: expect.any(String), text: '' } }])
    expect(pro.frames).toEqual([{ t: 'chief.end' }])
    expect(desk.say(clip({ answers: noted() }))).toBe(false)
  })

  it('with nobody there to answer, the light does not think on', () => {
    const { heard, plug } = deskOf()
    const pro = plug()
    heard.open = false
    pro.note('Yes.')
    pro.control('next')
    expect(pro.frames).toEqual([{ t: 'chief.end' }, { t: 'chief.end' }])
  })

  it('a think nobody answers ends in a minute, as on the Pro, which ends the talk by it', async () => {
    const { desk, noted, plug } = deskOf()
    const pro = plug()
    pro.note('Yes.')
    await pass(60_000)
    expect(pro.frames).toEqual([])
    expect(pro.logged).toEqual(['chief: no answer in 60s'])
    expect(desk.say(clip({ answers: noted() }))).toBe(false)
  })

  it('nothing to say ends the thinking, once', () => {
    const { desk, plug } = deskOf()
    const pro = plug()
    desk.end()
    expect(pro.frames).toEqual([])
    pro.note('Thanks.')
    desk.end()
    desk.end()
    expect(pro.frames).toEqual([{ t: 'chief.end' }])
    // It was for Chief: they have their whole time again.
    pro.note('Okay.')
    desk.end(true)
    expect(pro.frames.at(-1)).toEqual({ t: 'chief.end', renews: true })
  })
})

describe('a talk that Chief ends for another app', () => {
  // Another app took the computer's microphone: and Chief is not set quiet.
  it('is cut on every Pro, and none is set quiet', async () => {
    const { desk, lines, plug, states } = deskOf(), pro = plug()
    expect(desk.say(clip())).toBe(true)
    await settled()
    lines.length = 0
    desk.ends()
    await settled()
    expect([pro.frames.at(-1), lines, states.at(-1)]).toEqual([{ t: 'chief.over' }, [{ over: 'lost' }], { pro: true, quiet: false, device: pro.pro.its }])
    const { length } = pro.frames
    desk.ends()
    await settled()
    expect([pro.frames.length, lines.length]).toEqual([length, 1])
  })
})

// Firmware 0.1.6424 to 0.1.6445 sends it: Chief is quiet when they say so, and else he is not.
it('a hold of the light is heard by nobody: Chief is as quiet as he was, and what he says and the talk go on', async () => {
  const { desk, deps, lines, noted, plug, setQuiet, states } = deskOf(), pro = plug()
  pro.control('talk')
  pro.note('How is api?')
  expect(desk.say(clip({ answers: noted(), text: 'It still runs.', more: true }))).toBe(true)
  await settled()
  const told = lines.length
  vi.mocked(deps.here).mockClear()
  for (const is of [false, true]) {
    setQuiet(is)
    const { length } = states
    for (const op of ['quiet', 'voice']) pro.control(op, { by: 'hold' })
    await settled()
    if (!is) expect([lines.length, pro.pro.talks]).toEqual([told, true])
    expect([states.length, states.at(-1)!.quiet, vi.mocked(deps.here).mock.calls]).toEqual([length, is, []])
  }
})

describe('"be quiet"', () => {
  it('is answered in full on its Pro, and then Chief is quiet until the time it carries', async () => {
    const { desk, deps, noted, plug } = deskOf()
    const pro = plug()
    pro.control('talk')
    pro.note('Be quiet.')
    pro.plays = false
    const until = '2026-12-30T10:10:00.000Z'
    expect(desk.say(clip({ answers: noted(), text: 'Okay.', ends: true, quiet: until }))).toBe(true)
    await pass(5_000)
    expect(deps.quiet.told).not.toHaveBeenCalled()
    pro.plays = true
    pro.say({ t: 'chief.played', id: 7, ok: true })
    await settled()
    expect(vi.mocked(deps.quiet.told).mock.calls).toEqual([[until]])
    expect(desk.say(clip({ id: 8 }))).toBe(false)
  })

  it('with no Pro to say it on, is quiet at once', async () => {
    const { desk, deps } = deskOf()
    expect(desk.say(clip({ text: 'Okay.', ends: true, quiet: '2026-12-30T10:10:00.000Z' }))).toBe(false)
    await settled()
    expect(deps.quiet.told).toHaveBeenCalledOnce()
  })
})

describe('which clips are taken', () => {
  it('Chief speaks first on a Pro that is awake, not quiet, not talked to and not speaking', async () => {
    const { desk, plug, setQuiet } = deskOf()
    expect(desk.say(clip({ id: 1 }))).toBe(false)
    const pro = plug()
    pro.talks = 'chief'
    expect(desk.say(clip({ id: 2 }))).toBe(false)
    pro.talks = undefined
    setQuiet(true)
    expect(desk.say(clip({ id: 3 }))).toBe(false)
    setQuiet(false)
    pro.pro.sleep(true)
    expect(desk.say(clip({ id: 4 }))).toBe(false)
    pro.pro.sleep(false)
    expect(desk.say(clip())).toBe(true)
    expect(desk.say(clip({ id: 8 }))).toBe(false)
    await settled()
    expect(pro.sentOf('chief.say')).toEqual([{ t: 'chief.say', id: 7, answer: false, ends: false }])
  })

  // "Later.", and at once a question, whose words were there first. As "I'll remind you." began to sound the light thought no more, and the answer to the
  // question, ready 8 ms after that, was refused twice (chiefTalk.e2e.ts, "made out before the first", 2026-12-30).
  it.each([['is answered as well', false], ['but not once they have gone on to speak', true]])('the second of two things in a row, made out before the first, %s', async (_what, goOn) => {
    const { desk, lines, noted, plug } = deskOf(), pro = plug()
    pro.control('talk')
    pro.pro.begun(); pro.pro.recorded(true); pro.pro.listensOn()
    pro.pro.begun(); pro.pro.recorded(true)
    pro.pro.heard('How many orders came in?', 20)
    const second = noted()
    pro.pro.heard('Later.', 700, undefined, [], true)
    pro.thinking = true
    expect(desk.say(clip({ id: 7, text: "I'll remind you.", answers: noted() }))).toBe(true)
    await pass(3_000)
    pro.thinking = false
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
    pro.pro.begun()
    if (goOn) { pro.words = { text: 'And', isFinal: false } as never; pro.pro.listened() }
    expect(desk.say(clip({ id: 8, text: 'Four came in this morning.', answers: second }))).toBe(!goOn)
  })

  it('news in a talk comes only into a silence: while somebody speaks there it is not taken, and stands before no answer', async () => {
    const { desk, lines, plug } = deskOf(), pro = plug()
    expect(desk.say(clip({ id: 7 }))).toBe(true)
    await settled()
    pro.talks = 'chief'
    expect(desk.say(clip({ id: 8, news: true }))).toBe(false)
    pro.hasSpeech = false; pro.words = { text: 'How long', behindMs: 0, listenedMs: 900, isFinal: false, unsure: [] }
    expect(desk.say(clip({ id: 9, news: true }))).toBe(false)
    pro.words = { text: '', behindMs: 0, listenedMs: 900, isFinal: false, unsure: [] }; pro.unheard = true
    expect(desk.say(clip({ id: 10, news: true }))).toBe(true)
    await settled()
    expect(said(lines).map(({ said: { id } }) => id)).toEqual([7, 10])
  })

  it('goes on in a talk while the open microphone has heard nothing, and never speaks over the person', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    /** Chief asks, and its microphone opens. */
    const asks = async (id: number) => {
      pro.talks = undefined
      expect(desk.say(clip({ id }))).toBe(true)
      await settled()
      pro.talks = 'chief'
    }
    const last = () => said(lines).at(-1)
    await asks(7)
    pro.unheard = true
    expect(desk.say(clip({ id: 8 }))).toBe(true)
    await settled()
    expect(last()).toEqual({ said: { id: 8, ok: true } })
    // Somebody began before it came: the Pro knows. It is not said over them, nor after words of theirs.
    await asks(9)
    pro.unheard = false
    expect(desk.say(clip({ id: 10 }))).toBe(true)
    await pass(3_000)
    expect(last()).toEqual({ said: { id: 9, ok: true } })
    pro.talks = undefined
    pro.note('And the label?')
    expect(last()).toEqual({ said: { id: 10, ok: false } })
    pro.pro.end()
    // The note it became is theirs, a touch is theirs, and so is any microphone still open 20 s on.
    await asks(11)
    pro.control('stop')
    expect(desk.say(clip({ id: 12 }))).toBe(false)
    await asks(13)
    pro.talks = undefined
    pro.note('Wait')
    expect(desk.say(clip({ id: 14 }))).toBe(false)
    // Not for Chief, and the microphone is open again: it may go on.
    pro.pro.end()
    pro.talks = 'chief'
    pro.unheard = true
    expect(desk.say(clip({ id: 114 }))).toBe(true)
    await settled()
    expect(last()).toEqual({ said: { id: 114, ok: true } })
    await asks(15)
    await pass(20_000)
    expect(desk.say(clip({ id: 16 }))).toBe(false)
    // One that ends the talk opened none.
    pro.talks = undefined
    expect(desk.say(clip({ id: 17, ends: true }))).toBe(true)
    await settled()
    pro.talks = 'chief'
    expect(desk.say(clip({ id: 18 }))).toBe(false)
  })

  it('an answer is to what was said last, quiet or not', async () => {
    const { desk, noted, plug, setQuiet } = deskOf()
    const pro = plug()
    setQuiet(true)
    pro.note('What waits?')
    const older = noted()
    pro.note('No, wait.')
    expect(desk.say(clip({ id: 1, answers: older }))).toBe(false)
    expect(desk.say(clip({ id: 2, answers: 'made up' }))).toBe(false)
    // Its own words never come in the middle of a person's question.
    expect(desk.say(clip({ id: 3 }))).toBe(false)
    expect(desk.say(clip({ answers: noted(), about: 'd1', ends: true }))).toBe(true)
    await settled()
    expect(pro.sentOf('chief.say')).toEqual([{ t: 'chief.say', id: 7, answer: true, about: 'd1', ends: true }])
    // Answered: the same note has no second answer.
    await settled()
    expect(desk.say(clip({ id: 8, answers: noted() }))).toBe(false)
  })

  it('a row asks for words: they are said, quiet or not, on the Pro that was touched', async () => {
    const { desk, plug, setQuiet } = deskOf()
    const idle = plug()
    const touched = plug()
    touched.refuses = true
    setQuiet(true)
    touched.control('next')
    expect(desk.say(clip())).toBe(true)
    await settled()
    expect(idle.sentOf('chief.say')).toEqual([])
    expect(touched.sentOf('chief.say')).toEqual([{ t: 'chief.say', id: 7, answer: true, ends: false }])
    // The talk is on there, quiet or not; once it is over Chief begins none.
    touched.control('over', { by: 'silence' })
    idle.pro.sleep(true)
    expect(desk.say(clip({ id: 8 }))).toBe(false)
  })
})

describe('a clip on its way', () => {
  it('the sound these tests send is no two frames alike', () => {
    const sound = soundOf(1)
    expect(new Set(Array.from({ length: 8 }, (_, i) => sound.subarray(i * 4_096, (i + 1) * 4_096).toString('hex'))).size).toBe(8)
  })

  /** One said to its end or not, and what the Pro had of it. */
  async function spoken(setup: (pro: FakePro) => void, seconds = 1, wait = 60_000) {
    const all = deskOf({ voice: async () => voiceOf(seconds) })
    const pro = all.plug()
    setup(pro)
    expect(all.desk.say(clip())).toBe(true)
    await pass(wait)
    return { ...all, pro, sound: loud(soundOf(seconds)) }
  }

  it('goes 4,096 bytes at a time, each after the word on the one before, and is told once it was heard', async () => {
    const { lines, pro, sound } = await spoken(() => {})
    expect(pro.starts).toEqual([0, 4_096, 8_192, 12_288, 16_384, 20_480, 24_576, 28_672])
    expect(pro.spoken!.equals(sound)).toBe(true)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
    // Once, as the Pro has the first of it.
    const speaks = lines.flatMap((line) => ('speaks' in line ? [line.speaks] : []))
    expect(speaks).toEqual([{ id: 7, voice: expect.any(Number), began: expect.any(Number) }])
    expect(speaks[0]!.began).toBeGreaterThanOrEqual(speaks[0]!.voice)
    expect(pro.sentOf('chief.end')).toEqual([])
    expect(pro.logged).toEqual([expect.stringMatching(/^chief: clip 1\.0s · voice \d+ms, there \d+ms · played$/)])
  })

  it('a frame that was lost is sent once more, and so is one whose word was', async () => {
    for (const lose of ['lostFrames', 'lostAcks'] as const) {
      const { lines, pro, sound } = await spoken((fake) => { fake[lose] = 1 })
      expect(pro.starts.slice(0, 3), lose).toEqual([0, 0, 4_096])
      expect(pro.spoken!.equals(sound), lose).toBe(true)
      expect(said(lines), lose).toEqual([{ said: { id: 7, ok: true } }])
    }
  })

  // The Pro speaks with a quarter of a second in hand. Sent again after a whole one, a frame lost as the speaker started left a hole of
  // 0.7 s after Chief's first word, in 27 of 73 clips (2026-12-29).
  describe('one lost in the middle of a clip', () => {
    /** The [nth] frame of its sound does not arrive, nor the [times] - 1 after it; when each was sent. */
    const loses = (nth: number, times = 1) => {
      const all = deskOf(), pro = all.plug(), at: number[] = []
      const { sound } = pro.port
      pro.port.sound = (packet) => { at.push(performance.now()); if (at.length === nth) pro.lostFrames = times; return sound(packet) }
      return { ...all, pro, gaps: () => at.slice(1).map((ms, i) => ms - at[i]!) }
    }

    it('goes again long before the speaker runs dry', async () => {
      const { desk, lines, pro, gaps } = loses(3)
      desk.say(clip())
      await pass(2_000)
      expect(pro.starts.slice(0, 5)).toEqual([0, 4_096, 8_192, 8_192, 12_288])
      expect(gaps().slice(0, 4)).toEqual([0, 0, 120, 0])
      expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
    })

    it('goes again at once when the Pro says that it lost something, and none of another clip or none under way does', async () => {
      const { desk, pro, gaps } = loses(3)
      pro.pro.lost()
      desk.say(clip())
      await pass(10)
      pro.pro.lost()
      await pass(1_000)
      expect(gaps().slice(0, 4)).toEqual([0, 0, 10, 0])
      const sent = pro.starts.length
      pro.pro.lost()
      await pass(1_000)
      expect(pro.starts).toHaveLength(sent)
    })

    it('goes less and less often to a Pro that answers nothing', async () => {
      const { desk, gaps } = loses(3, 1_000)
      desk.say(clip())
      await pass(6_000)
      expect(gaps().slice(2)).toEqual([120, 240, 480, 960, 1_000, 1_000, 1_000, 1_000])
    })
  })

  it('a first frame that is lost each time is given up after ten seconds, and the light stops thinking', async () => {
    const { desk, lines, noted, plug } = deskOf()
    const pro = plug()
    pro.note('Yes?')
    pro.lostFrames = Infinity
    desk.say(clip({ answers: noted() }))
    await pass(9_999)
    expect(said(lines)).toEqual([])
    await pass(2)
    pro.lostFrames = 0
    expect(new Set(pro.starts)).toEqual(new Set([0]))
    expect(said(lines)).toEqual([{ said: { id: 7, ok: false } }])
    expect(pro.sentOf('chief.end')).toEqual([{ t: 'chief.end' }])
    expect(pro.logged[0]).toMatch(/not taken$/)
    // It may speak again.
    expect(desk.say(clip({ id: 8 }))).toBe(true)
  })

  // Given up after two seconds, the Pro sat with half a clip for 25 s: a light that thinks, no microphone, and every new clip
  // refused as it still spoke (a loaded computer, 2026-12-29).
  it('goes on where it was after a time in which nothing got through, for as long as the Pro waits for more', async () => {
    const stall = (seconds: number) => (fake: FakePro) => {
      const ack = fake.ack.bind(fake)
      fake.ack = (id, offset) => { if (offset === 12_288) fake.lostFrames = seconds; ack(id, offset) }
    }
    const { lines, pro, sound } = await spoken(stall(12))
    expect(pro.starts.filter((at) => at === 12_288)).toHaveLength(13)
    expect(pro.spoken!.equals(sound)).toBe(true)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
    const gone = await spoken(stall(1_000), 1, 25_500)
    expect(said(gone.lines)).toEqual([{ said: { id: 7, ok: false } }])
    expect(gone.desk.say(clip({ id: 8 }))).toBe(true)
  })

  it('goes on from what the Pro holds, also when that is less than was sent', async () => {
    const { pro, sound } = await spoken((fake) => { fake.short = 1 })
    expect(pro.starts.slice(0, 3)).toEqual([0, 2_048, 6_144])
    expect(pro.spoken!.equals(sound)).toBe(true)
  })

  it('waits for the clip before it to leave the speaker', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    pro.speakerBusy = true
    desk.say(clip())
    await pass(350)
    expect(pro.starts).toEqual([0, 0, 0, 0])
    pro.speakerBusy = false
    await pass(100)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
  })

  it('the late word on a frame sent twice does not have the next one sent twice', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    const words: Array<() => void> = []
    pro.ack = (id, offset) => { words.push(() => pro.say({ t: 'chief.ack', id, offset })) }
    desk.say(clip())
    await pass(120)
    expect(pro.starts).toEqual([0, 0])
    words[0]!()
    await settled()
    expect(pro.starts).toEqual([0, 0, 4_096])
    words[1]!()
    await pass(50)
    words[2]!()
    await settled()
    expect(pro.starts).toEqual([0, 0, 4_096, 8_192])
    expect(said(lines)).toEqual([])
  })

  it('the late word on the last frame does not end the wait for the clip to be heard', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    pro.plays = false
    desk.say(clip())
    await settled()
    pro.say({ t: 'chief.ack', id: 7, offset: 32_000 })
    await pass(900)
    expect(said(lines)).toEqual([])
    pro.say({ t: 'chief.played', id: 7, ok: true })
    await settled()
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
  })

  it('one the Pro refuses is not sent on', async () => {
    const { lines, pro } = await spoken((fake) => { fake.refuses = true })
    expect(pro.starts).toEqual([0])
    expect(said(lines)).toEqual([{ said: { id: 7, ok: false } }])
    expect(pro.logged[0]).toMatch(/refused$/)
  })

  it('one that did not reach its end, or was not heard of again, was not said', async () => {
    const first = await spoken((fake) => { fake.plays = false }, 1, 0)
    first.pro.say({ t: 'chief.played', id: 7, ok: 'yes' })
    await settled()
    expect(said(first.lines)).toEqual([{ said: { id: 7, ok: false } }])

    const second = await spoken((fake) => { fake.plays = false }, 2, 6_999)
    expect(said(second.lines)).toEqual([])
    await pass(1)
    expect(said(second.lines)).toEqual([{ said: { id: 7, ok: false } }])
    expect(second.pro.logged[0]).toMatch(/not heard of again$/)
  })

  it.each<[string, (pro: FakePro) => void]>([
    ['a touch', (pro) => pro.control('stop')],
    ['a tap that ends the talk', (pro) => pro.control('over', { by: 'tap' })],
    ['a tap on a decision', (pro) => pro.control('next')],
    ['words of theirs', (pro) => pro.note('Wait.')],
    ['a locked computer', (pro) => pro.pro.sleep(true)],
    ['an unplugged Pro', (pro) => pro.pro.close()],
  ])('%s ends it: nothing more is sent, and it is told once', async (_name, cut) => {
    const { desk, lines, plug } = deskOf({ voice: async () => voiceOf(10) })
    const pro = plug()
    pro.ack = () => {}
    desk.say(clip())
    await settled()
    expect(pro.starts).toEqual([0])
    cut(pro)
    await pass(60_000)
    expect(pro.starts).toEqual([0])
    expect(said(lines)).toEqual([{ said: { id: 7, ok: false } }])
  })

  it('cut while the voice still makes it, it never reaches the Pro, and the next is taken at once', async () => {
    let made!: () => void
    const waits = new Promise<void>((resolve) => { made = resolve })
    const slow: VoiceAccess = { async *speak() { await waits; yield soundOf(1) } }
    const { desk, deps, lines, plug } = deskOf({ voice: vi.fn(async () => slow) })
    const pro = plug()
    desk.say(clip())
    await settled()
    pro.control('next')
    vi.mocked(deps.voice).mockResolvedValue(voiceOf())
    expect(desk.say(clip({ id: 8 }))).toBe(true)
    made()
    await settled()
    expect(pro.sentOf('chief.say').map(({ id }) => id)).toEqual([8])
    expect(said(lines)).toEqual(expect.arrayContaining([{ said: { id: 7, ok: false } }, { said: { id: 8, ok: true } }]))
    expect(said(lines)).toHaveLength(2)
  })

  it('with no voice, one that fails and one that hangs, the light stops thinking and Chief is told', async () => {
    const failing: VoiceAccess = { async *speak() { yield Buffer.alloc(2); throw new Error('the words of a stranger') } }
    const hanging: VoiceAccess = { async *speak(_text, signal) {
      await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      yield Buffer.alloc(0)
    } }
    // AbortSignal.timeout is not reached by fake timers.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const stop = new AbortController()
      setTimeout(() => stop.abort(new DOMException('late', 'TimeoutError')), ms)
      return stop.signal
    })
    for (const voice of [null, failing, hanging]) {
      const { desk, lines, noted, plug } = deskOf({ voice: async () => voice })
      const pro = plug()
      pro.note('Yes?')
      expect(desk.say(clip({ answers: noted() }))).toBe(true)
      await pass(20_000)
      expect(said(lines)).toEqual([{ said: { id: 7, ok: false } }])
      expect(pro.frames).toEqual([{ t: 'chief.end' }])
      expect(pro.logged.join()).not.toContain('stranger')
    }
    vi.mocked(AbortSignal.timeout).mockRestore()
  })

  it('a sentence that takes longer than a clip is said as far as one goes, and is not all said', async () => {
    const { lines, pro } = await spoken(() => {}, 17)
    expect(pro.spoken).toHaveLength(512_000)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: false } }])
    expect(pro.logged).toEqual([expect.stringMatching(/^chief: clip 16\.0s · not all of it/)])
  })

  it('a port that closes under it ends it', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    pro.up = false
    desk.say(clip())
    await settled()
    expect(said(lines)).toEqual([{ said: { id: 7, ok: false } }])
    pro.up = true
    const { sound } = pro.port
    pro.port.sound = async (packet) => { pro.up = false; return sound(packet) }
    desk.say(clip({ id: 8 }))
    await pass(2_000)
    expect(said(lines)).toHaveLength(2)
    expect(pro.logged.at(-1)).toMatch(/^chief: not said · /)
  })
})

describe('a clip that comes in pieces', () => {
  /** A voice whose texts are made when the test says so, each byte by its text. */
  const byHand = () => {
    const asked: string[] = []
    const make = new Map<string, () => void>()
    const voice: VoiceAccess = { async *speak(text) {
      asked.push(text)
      await new Promise<void>((resolve) => make.set(text, resolve))
      yield soundOf(text.length / 10)
    } }
    return { asked, voice, make: async (text: string) => { make.get(text)!(); await settled() } }
  }
  const speaks = (pro: FakePro) => pro.began !== undefined

  it('is heard from its first sentence, while the next is still thought of', async () => {
    const { asked, voice, make } = byHand()
    const { desk, lines, noted, plug } = deskOf({ voice: async () => voice })
    const pro = plug()
    pro.note('What waits?')
    const answers = noted()
    expect(desk.say(clip({ text: 'Two things.', answers, more: true }))).toBe(true)
    await settled()
    // Nothing is told the Pro before there is sound.
    expect([asked, pro.frames]).toEqual([['Two things.'], []])
    await make('Two things.')
    expect(speaks(pro)).toBe(true)
    expect(pro.spoken).toBeUndefined()
    await pass(800)
    expect(desk.say(clip({ text: 'The beta first.', answers, more: true }))).toBe(true)
    expect(desk.say(clip({ text: 'Okay, bye.', answers, ends: true }))).toBe(true)
    await settled()
    // Asked for while the one before is said, and said in their order.
    expect(asked).toEqual(['Two things.', 'The beta first.', 'Okay, bye.'])
    await make('Okay, bye.')
    expect(pro.spoken).toBeUndefined()
    await make('The beta first.')
    expect(pro.spoken!.equals(Buffer.concat([1.1, 1.5, 1].map((seconds) => loud(soundOf(seconds)))))).toBe(true)
    // That the talk is over with it is known with the last.
    expect(pro.listens).toBe(false)
    expect(pro.sentOf('chief.say')).toEqual([{ t: 'chief.say', id: 7, answer: true, ends: false }, { t: 'chief.say', id: 7, answer: true, ends: true }])
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
    expect(desk.say(clip({ text: 'And more.', answers }))).toBe(false)
  })

  it('may end with no more to say: the last frame has the length, and no sound', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    desk.say(clip({ more: true }))
    await settled()
    expect([speaks(pro), pro.spoken]).toEqual([true, undefined])
    expect(desk.say(clip({ text: '' }))).toBe(true)
    await settled()
    expect(pro.starts.at(-1)).toBe(32_000)
    expect(pro.spoken!.equals(loud(soundOf(1)))).toBe(true)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
    // One that says nothing at all is none.
    expect(desk.say(clip({ id: 8, text: '' }))).toBe(false)
  })

  it('that is over takes what was still to come with it', async () => {
    for (const over of [(pro: FakePro) => pro.control('stop'), (pro: FakePro) => pro.say({ t: 'chief.played', id: 7, ok: false })]) {
      const { desk, lines, plug } = deskOf()
      const pro = plug()
      desk.say(clip({ more: true }))
      await settled()
      over(pro)
      await settled()
      expect(desk.say(clip({ text: 'The rest.' }))).toBe(false)
      await pass(60_000)
      expect(said(lines)).toEqual([{ said: { id: 7, ok: false } }])
      expect(desk.say(clip({ id: 8 }))).toBe(true)
    }
    // So does one that was never taken: its rest is not said for the whole.
    const { desk, plug } = deskOf()
    const pro = plug()
    pro.talks = 'chief'
    expect(desk.say(clip({ more: true }))).toBe(false)
    pro.talks = undefined
    expect(desk.say(clip({ text: 'The rest.' }))).toBe(false)
  })

  it('stays open while a slow model thinks: "One moment.", and 20 s later the answer, in the same clip', async () => {
    const { desk, lines, noted, plug } = deskOf()
    const pro = plug()
    pro.note('Why is that?')
    const answers = noted()
    desk.say(clip({ text: 'One moment.', answers, more: true }))
    await pass(20_000)
    expect([speaks(pro), said(lines)]).toEqual([true, []])
    expect(desk.say(clip({ text: 'It waits for the button.', answers }))).toBe(true)
    await settled()
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
    expect(pro.sentOf('chief.say')).toHaveLength(1)
  })

  it('whose next piece does not come at all ends where it is, 25 s on', async () => {
    const { desk, lines, plug } = deskOf()
    plug()
    desk.say(clip({ more: true }))
    await pass(24_999)
    expect(said(lines)).toEqual([])
    await pass(1)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
  })

  it('too short to begin with, and never gone on with, is said for what it is', async () => {
    const { desk, lines, plug } = deskOf({ voice: async () => voiceOf(0.2) })
    const pro = plug()
    desk.say(clip({ text: 'Yes.', more: true }))
    await pass(24_999)
    expect([speaks(pro), said(lines)]).toEqual([false, []])
    await pass(1)
    expect(pro.spoken).toHaveLength(6_400)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
  })

  it('whose voice fails on the way is said as far as it was made, and is not all said', async () => {
    const voice: VoiceAccess = { async *speak(text) { if (text === 'Second.') throw new Error('the words of a stranger'); yield soundOf(1) } }
    const { desk, lines, plug } = deskOf({ voice: async () => voice })
    const pro = plug()
    desk.say(clip({ more: true }))
    desk.say(clip({ text: 'Second.', more: true }))
    desk.say(clip({ text: 'Third.' }))
    await pass(10_000)
    expect(pro.spoken!.equals(loud(soundOf(1)))).toBe(true)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: false } }])
    expect(pro.logged.join()).toMatch(/not all said · Error/)
    expect(pro.logged.join()).not.toContain('stranger')
  })
})

describe('what Chief may say in a moment', () => {
  /** A voice whose texts are made, or fail, when the test says so; and those it was told to stop. */
  const byHand = () => {
    const asked: string[] = [], stopped: string[] = []
    const make = new Map<string, (sound: Buffer | Error) => void>()
    const voice: VoiceAccess = { async *speak(text, signal) {
      asked.push(text)
      signal.addEventListener('abort', () => stopped.push(text), { once: true })
      const sound = await new Promise<Buffer | Error>((resolve) => make.set(text, resolve))
      if (sound instanceof Error) throw sound
      yield sound
    } }
    const all = deskOf({ voice: async () => voice }), pro = all.plug()
    pro.note('Is the beta ready?')
    const answers = all.noted()
    return { ...all, asked, stopped, pro, says: (text: string) => all.desk.say(clip({ text, answers })), make: async (text: string, sound: Buffer | Error = soundOf(1)) => { make.get(text)!(sound); await settled() } }
  }
  const voiceMs = (lines: ChiefLine[]) => lines.flatMap((line) => ('speaks' in line ? [line.speaks.voice] : []))

  it('is asked of the voice once, and said from what is there; the Pro hears of it only then', async () => {
    const { asked, desk, lines, make, pro, says, stopped } = byHand()
    desk.makes('Yes, it is.')
    desk.makes('Yes, it is.')
    await settled()
    await make('Yes, it is.')
    await pass(400)
    expect([asked, pro.frames]).toEqual([['Yes, it is.'], []])
    expect(says('Yes, it is.')).toBe(true)
    await pass(3_000)
    expect(pro.spoken!.equals(loud(soundOf(1)))).toBe(true)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
    expect(voiceMs(lines)[0]).toBeLessThan(50)
    expect([asked, stopped]).toEqual([['Yes, it is.'], []])
  })

  it('is the beginning of a longer one too: only what comes behind it is asked for, at once and in the same feeling', async () => {
    const { asked, desk, make, pro, says, stopped } = byHand()
    desk.makes('[calm] Yes, it is.')
    await settled()
    await make('[calm] Yes, it is.')
    expect(says('[calm] Yes, it is. Docs has it too.')).toBe(true)
    await settled()
    expect(asked).toEqual(['[calm] Yes, it is.', '[calm] Docs has it too.'])
    await make('[calm] Docs has it too.')
    await pass(4_000)
    expect(pro.spoken!.equals(loud(Buffer.concat([soundOf(1), soundOf(1)])))).toBe(true)
    expect(stopped).toEqual([])
  })

  it('and what comes behind it is asked for once more where that failed: they do not hear half an answer', async () => {
    const { asked, desk, make, pro, says } = byHand()
    desk.makes('Yes, it is.')
    await settled()
    expect(says('Yes, it is. Docs has it too.')).toBe(true)
    await settled()
    await make('Docs has it too.', new Error('gone'))
    await make('Yes, it is.')
    await settled()
    expect(asked).toEqual(['Yes, it is.', 'Docs has it too.', 'Docs has it too.'])
    await make('Docs has it too.')
    await pass(4_000)
    expect(pro.spoken!.equals(loud(Buffer.concat([soundOf(1), soundOf(1)])))).toBe(true)
  })

  it('but not the beginning of another sentence', async () => {
    const { asked, desk, says, stopped } = byHand()
    desk.makes('Yes, it')
    await settled()
    expect(says('Yes, items are in.')).toBe(true)
    await settled()
    expect([asked, stopped]).toEqual([['Yes, it', 'Yes, items are in.'], ['Yes, it']])
  })

  it('goes on as the rest of it comes, where it is said before it is made', async () => {
    const { asked, desk, lines, make, pro, says } = byHand()
    desk.makes('Yes, it is.')
    await pass(200)
    expect(says('Yes, it is.')).toBe(true)
    await pass(300)
    await make('Yes, it is.')
    await pass(3_000)
    expect([asked, pro.spoken!.equals(loud(soundOf(1)))]).toEqual([['Yes, it is.'], true])
    // As they waited for it: from being said to its sound.
    expect(voiceMs(lines)[0]).toBeGreaterThanOrEqual(300)
    expect(voiceMs(lines)[0]).toBeLessThan(400)
  })

  it('is stopped for other words, to be made or said', async () => {
    const { asked, desk, make, pro, says, stopped } = byHand()
    desk.makes('Yes, it is.')
    await settled()
    desk.makes('Not yet.')
    await settled()
    expect(stopped).toEqual(['Yes, it is.'])
    expect(says('I do not know.')).toBe(true)
    await settled()
    expect([asked, stopped]).toEqual([['Yes, it is.', 'Not yet.', 'I do not know.'], ['Yes, it is.', 'Not yet.']])
    await make('I do not know.')
    await pass(3_000)
    expect(pro.spoken!.equals(loud(soundOf(1)))).toBe(true)
  })

  it('leaves alone what an agent says in its own voice, and is not said in that', async () => {
    const { asked, desk, lines, pro, stopped } = byHand()
    pro.control('next', { to: 'site' })
    desk.makes('Yes, it is.')
    await settled()
    desk.say(clip({ text: 'Yes, it is.', to: 'site', voice: 'v1' }))
    await settled()
    expect([lines.some((line) => 'said' in line), asked, stopped]).toEqual([false, ['Yes, it is.', 'Yes, it is.'], []])
  })

  it('that failed before it was heard is asked for anew, whether it was said by then or not', async () => {
    for (const isSaid of [false, true]) {
      const { asked, desk, lines, make, says } = byHand()
      desk.makes('Yes, it is.')
      await settled()
      if (isSaid) says('Yes, it is.')
      await settled()
      await make('Yes, it is.', new Error('refused'))
      if (!isSaid) says('Yes, it is.')
      await settled()
      expect(asked).toEqual(['Yes, it is.', 'Yes, it is.'])
      await make('Yes, it is.')
      await pass(3_000)
      expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
    }
  })

  it('is thrown away without words, after ten seconds, and as the talk is over', async () => {
    for (const goes of [({ desk }: ReturnType<typeof byHand>) => desk.makes(), () => pass(10_000), ({ pro }: ReturnType<typeof byHand>) => pro.control('over')]) {
      const made = byHand()
      made.pro.control('talk')
      made.desk.makes('Yes, it is.')
      await settled()
      expect(made.stopped).toEqual([])
      await goes(made)
      await settled()
      expect(made.stopped).toEqual(['Yes, it is.'])
    }
  })

  it('is stopped with the clip it is said in', async () => {
    const { asked, desk, pro, says, stopped } = byHand()
    desk.makes('Yes, it is.')
    await settled()
    says('Yes, it is.')
    await settled()
    pro.control('stop')
    await settled()
    expect([asked, stopped]).toEqual([['Yes, it is.'], ['Yes, it is.']])
  })

  it('asks nothing of a voice that is out', async () => {
    const { asked, desk } = byHand()
    desk.isOut('voice', true)
    await pass(3_000)
    const before = asked.length
    desk.makes('Yes, it is.')
    await settled()
    expect(asked).toHaveLength(before)
  })
})

// With the voice and the model refused for hours the Pro looked alive: it listened, it thought, and it said nothing (2026-12-29).
describe('a voice or a model that is out', () => {
  const ISO = expect.stringMatching(/^\d{4}-.*Z$/)

  it('tells of its model alone whether a round dial may show him: a voice that is out may only be away', async () => {
    const { desk, deps } = deskOf()
    desk.isOut('voice', true); desk.isOut('voice', false)
    expect([deps.face.came.mock.calls.length, deps.face.refused.mock.calls.length]).toEqual([0, 0])
    desk.isOut('model', false)
    expect([deps.face.came.mock.calls.length, deps.face.refused.mock.calls.length]).toEqual([1, 0])
    desk.isOut('model', true)
    expect([deps.face.came.mock.calls.length, deps.face.refused.mock.calls.length]).toEqual([1, 1])
  })

  it('takes Chief off every Pro, ends the talk, and no clip is taken; both back, it is there again with all it shows', async () => {
    const { desk, lines, states, plug } = deskOf()
    const pros = [plug(), plug()]
    desk.list(rows(2))
    await settled()
    pros[0]!.control('talk')
    for (const pro of pros) pro.frames.length = 0
    lines.length = 0
    desk.isOut('model', true)
    await settled()
    expect(pros.map(({ frames }) => frames)).toEqual([[{ t: 'chief.gone' }], [{ t: 'chief.gone' }]])
    expect(lines).toEqual([{ out: ISO }, { over: 'lost' }])
    expect(states.at(-1)).toEqual({ pro: false, quiet: false })
    expect(desk.say(clip())).toBe(false)
    // What is shown meanwhile waits: a Pro that comes is told nothing of Chief.
    desk.list(rows(1))
    desk.keys(['a1'])
    const late = plug()
    await late.pro.ready()
    desk.isOut('voice', true)
    desk.isOut('model', false)
    await settled()
    expect([pros[0]!.frames.length, late.frames]).toEqual([1, []])
    desk.isOut('voice', false)
    await settled()
    for (const pro of [...pros, late]) expect(pro.frames.slice(-4)).toEqual([VOLUME, { t: 'chief.ready', overs: true }, ...shown(1), { t: 'chief.keys', ids: ['a1'] }])
    // Since the first of the two went.
    const { out } = lines[0] as { out: string }
    expect(lines.filter((line) => 'out' in line || 'back' in line)).toEqual([{ out }, { back: out }])
    expect(states.at(-1)).toEqual({ pro: true, quiet: false, device: late.pro.its })
    expect(desk.say(clip())).toBe(true)
  })

  it.each([['en', 'voice'], ['vi', 'voice'], ['en', 'model']] as const)('used up for the day it says so and from when it can answer, not that it is out of reach (%s, %s)', async (lang, what) => {
    const until = Math.ceil(Date.now() / 86_400_000) * 86_400_000, said: string[] = []
    const all = deskOf({ voice: async () => ({ speak: (text, signal) => { said.push(text); return voiceOf().speak(text, signal) } }) }), pro = all.plug()
    pro.lang = lang
    pro.control('talk')
    all.desk.isOut(what, true, until)
    await pass(1_000)
    // Of the model Chief's process says it.
    expect(said).toEqual(what === 'voice' ? [usedUpSaid(lang, { until })] : [])
    await pass(60_000)
    pro.control('talk')
    await pass(3_000)
    expect(said.at(-1)).toBe(usedUpSaid(lang, { until }))
    // The later of the two, and not that it was used up once.
    all.desk.isOut('voice', true, undefined); all.desk.isOut('model', false)
    expect(all.desk.outSaid(lang)).toBe(OUT[lang])
  })

  it.each([['its voice', false], ['its model as well', true]])('a touch meanwhile begins nothing: it is a wish to know, looked into and told at once (%s)', async (_what, isModel) => {
    const { desk, deps, lines, plug } = deskOf()
    const pro = plug()
    desk.isOut('voice', true)
    if (isModel) desk.isOut('model', true)
    await settled()
    lines.length = 0
    for (const op of ['talk', 'next', 'seen', 'stop']) pro.control(op)
    expect(lines).toEqual([{ seen: true }, { seen: true }, { seen: true }, { seen: true }])
    expect(deps.look).toHaveBeenCalledTimes(4)
    expect(pro.pro.talks).toBe(false)
  })

  describe('is said by itself, from the sound this computer keeps', () => {
    const OUT = "[sorry] I've lost my connection. I'll tell you when I'm back."
    const texts = (deps: ChiefDeskDeps) => { const said: string[] = []; vi.mocked(deps.voice).mockImplementation(async () => ({ speak: (text, signal) => { said.push(text); return voiceOf().speak(text, signal) } })); return said }

    it('to those who talk to it, before the light goes; Chief hears of no clip it does not know', async () => {
      const { desk, deps, lines, plug } = deskOf()
      const spoke = texts(deps), pro = plug(), other = plug()
      pro.control('talk')
      pro.pro.begun()
      pro.note('What waits?')
      for (const one of [pro, other]) one.frames.length = 0
      lines.length = 0
      desk.isOut('voice', true)
      expect(other.frames).toEqual([{ t: 'chief.gone' }])
      await pass(100)
      expect(pro.frames).toEqual([{ t: 'chief.say', id: expect.any(Number), answer: true, ends: true }, { t: 'chief.gone' }])
      expect(spoke).toEqual([OUT])
      expect(lines).toEqual([{ out: ISO }, { over: 'lost' }])
      // The Pro's own word that the talk is over with it.
      pro.control('over', { by: 'end' })
      expect(lines).toHaveLength(2)
    })

    it('after what it was saying, as far as that was made', async () => {
      const { desk, deps, lines, plug } = deskOf()
      const said: string[] = []
      vi.mocked(deps.voice).mockImplementation(async () => ({ async *speak(text, signal) {
        said.push(text)
        // As the voice's watch has it: Chief is out before the piece is given up.
        if (text === 'And the button.') { desk.isOut('voice', true); throw new Error('refused') }
        yield* voiceOf().speak(text, signal)
      } }))
      const pro = plug()
      pro.plays = false
      pro.control('talk')
      pro.pro.begun()
      pro.note('What waits?')
      const answers = lines.flatMap((line) => 'heard' in line ? [line.heard.id] : [])[0]
      lines.length = pro.frames.length = 0
      expect(desk.say({ id: 7, text: 'The phone prices.', answers, more: true })).toBe(true)
      await pass(300)
      expect(desk.say({ id: 7, text: 'And the button.', answers })).toBe(true)
      await pass(300)
      expect(said).toEqual(['The phone prices.', 'And the button.'])
      // It is said on the glass still.
      expect(pro.frames.map(({ t }) => t)).toEqual(['chief.say'])
      expect(lines).toContainEqual({ out: ISO })
      pro.plays = true
      pro.say({ t: 'chief.played', id: 7, ok: true })
      await pass(3_000)
      expect(pro.frames).toEqual([expect.objectContaining({ id: 7 }), { t: 'chief.say', id: expect.any(Number), answer: false, ends: true }, { t: 'chief.gone' }])
      expect(said.at(-1)).toBe(OUT)
      expect(lines.filter((line) => 'said' in line || 'over' in line)).toEqual([{ said: { id: 7, ok: false } }, { over: 'lost' }])
    })

    // The Pro had opened its microphone once more before it knew: that began a talk on this computer alone, for up to ninety seconds.
    it('and a talk that its microphone began meanwhile is over with the light', async () => {
      const { desk, deps, plug } = deskOf(), pro = plug()
      pro.plays = false
      pro.control('talk')
      pro.pro.begun()
      desk.isOut('voice', true)
      await pass(300)
      const { id } = pro.sentOf('chief.say').at(-1)!
      pro.pro.begun()
      expect(pro.pro.talks).toBe(true)
      pro.say({ t: 'chief.played', id, ok: true })
      await pass(3_000)
      expect([pro.sentOf('chief.gone').length, pro.pro.talks, deps.talking.mock.lastCall]).toEqual([1, false, [false]])
    })

    it('and at a touch while it is out, once a minute at most', async () => {
      const { desk, deps, plug } = deskOf()
      const spoke = texts(deps), pro = plug()
      desk.isOut('model', true)
      await pass(1_000)
      // Its model's part Chief said itself.
      expect(spoke).toEqual([])
      const says = async () => { pro.control('seen'); await pass(3_000); return spoke.length }
      expect([await says(), await says()]).toEqual([1, 1])
      expect(pro.sentOf('chief.say')).toEqual([{ t: 'chief.say', id: expect.any(Number), answer: false, ends: true }])
      await pass(60_000)
      pro.spoken = undefined
      expect(await says()).toBe(2)
      // It is another clip: the Pro takes one whose number it has for that same one, and says nothing.
      expect(new Set(pro.sentOf('chief.say').map(({ id }) => id)).size).toBe(2)
      expect(pro.spoken).toBeDefined()
      expect(pro.sentOf('chief.gone')).toHaveLength(1)
      expect(pro.pro.talks).toBe(false)
    })

    it('at a touch only once it was looked into, a second at most: it may be back by then', async () => {
      for (const [what, looks, saidAfter] of [['voice', 300, 300], ['voice', 5_000, 1_000], ['model', 0, 1_000]] as const) {
        const { desk, deps, plug } = deskOf()
        const spoke = texts(deps), pro = plug()
        vi.mocked(deps.look).mockImplementation(() => new Promise((done) => setTimeout(done, looks)))
        desk.isOut(what, true)
        pro.control('seen')
        await pass(saidAfter - 1)
        expect(spoke).toEqual([])
        await pass(1)
        expect(spoke).toEqual([OUT])
      }
      const { desk, deps, plug } = deskOf()
      const spoke = texts(deps), pro = plug()
      vi.mocked(deps.look).mockImplementation(async () => { desk.isOut('voice', false) })
      desk.isOut('voice', true)
      pro.control('seen')
      await pass(3_000)
      expect([spoke, pro.frames.at(-1)]).toEqual([[], expect.objectContaining({ t: 'chief.keys' })])
    })

    // The voice is found out by any clip of it, those that are made to be kept too. The next piece of an answer is refused then, and the
    // light thought on for 25 s with the first.
    it('right after what there is of an answer that comes in pieces', async () => {
      const { desk, deps, noted, plug } = deskOf()
      const spoke = texts(deps), pro = plug()
      pro.note('How is api?')
      expect(desk.say(clip({ answers: noted(), text: 'It still runs.', more: true }))).toBe(true)
      await settled()
      desk.isOut('voice', true)
      expect(desk.say(clip({ text: 'Two tests are left.' }))).toBe(false)
      await pass(1_500)
      expect(spoke).toEqual(['It still runs.', OUT])
      expect(pro.sentOf('chief.gone')).toHaveLength(1)
    })

    it('is cut by a touch, and the light goes with it', async () => {
      for (const touch of [{ op: 'stop' }, { op: 'over', by: 'tap' }]) {
        const { desk, deps, plug } = deskOf()
        const spoke = texts(deps), pro = plug()
        pro.plays = false
        pro.control('talk')
        pro.pro.begun()
        pro.note('What waits?')
        desk.isOut('voice', true)
        await pass(100)
        expect(pro.sentOf('chief.gone')).toEqual([])
        pro.control(touch.op, touch)
        await pass(0)
        expect(pro.sentOf('chief.gone')).toHaveLength(1)
        expect(spoke).toEqual([OUT])
      }
    })

    it('not over what they are saying, nor where it is back by then', async () => {
      const { desk, deps, plug } = deskOf()
      const spoke = texts(deps), pro = plug()
      pro.control('talk')
      pro.pro.begun()
      pro.talks = 'chief'
      desk.isOut('voice', true)
      await pass(100)
      expect([spoke, pro.sentOf('chief.gone').length]).toEqual([[], 1])

      const again = deskOf(), back = again.plug()
      back.plays = false
      back.control('talk')
      back.note('What waits?')
      again.desk.isOut('voice', true)
      await pass(100)
      again.desk.isOut('voice', false)
      await pass(30_000)
      expect(back.sentOf('chief.gone')).toEqual([])
      expect(back.sentOf('chief.ready')).toHaveLength(1)
    })
  })

  it('is told to a Chief that starts meanwhile, and its Pro stays dark', async () => {
    const { desk, lines, plug } = deskOf()
    desk.isOut('voice', true)
    const pro = plug()
    lines.length = 0
    desk.came()
    await settled()
    expect(lines).toEqual([{ localPro: true }, { out: ISO }])
    expect(pro.frames).toEqual([])
  })
})

// Its USB block resets it now and then (#4851), in the middle of a talk too: it was back in four seconds, and said nothing.
describe('a Pro that comes back from a talk that its cable cut off', () => {
  const texts = (deps: ChiefDeskDeps) => { const said: string[] = []; vi.mocked(deps.voice).mockImplementation(async () => { const voice = voiceOf(); return { ...voice, speak: (text, signal) => { said.push(text); return voice.speak(text, signal) } } }); return said }

  it('goes on with it without a word: once, a clip with no sound in it opens its microphone again', async () => {
    const { desk, deps, lines, plug } = deskOf()
    const spoke = texts(deps)
    const pro = plug()
    pro.control('talk')
    pro.pro.begun()
    pro.pro.close()
    expect(lines.at(-1)).toEqual({ over: 'lost' })
    lines.length = 0
    await pass(4_000)
    const back = plug()
    await back.pro.ready()
    await pass(10_000)
    expect(back.spoken!.equals(Buffer.alloc(back.spoken!.length))).toBe(true)
    expect(back.sentOf('chief.say')).toEqual([{ t: 'chief.say', id: expect.any(Number), answer: false, ends: false }])
    expect([back.spoken !== undefined, back.listens, back.pro.talks]).toEqual([true, true, true])
    // Chief said none of it, and is told of no clip it does not know.
    expect(lines.filter((line) => 'said' in line || 'speaks' in line)).toEqual([])
    // Once: a keepalive says ready again.
    await back.pro.ready()
    await pass(5_000)
    expect([spoke, back.sentOf('chief.say').length]).toEqual([[], 1])
    // And Chief's own next clip goes on in it.
    expect(desk.say(clip({ id: 8 }))).toBe(true)
  })

  it('and nothing where it cut a line with an agent: that microphone is his, and the line is one press away', async () => {
    const { deps, plug } = deskOf()
    const spoke = texts(deps), pro = plug()
    pro.port.lines = true
    pro.control('screen', { screen: 'live' })
    pro.control('talk', { to: 'site' })
    pro.pro.begun('site')
    pro.pro.close()
    await pass(4_000)
    const back = plug()
    back.port.lines = true
    await back.pro.ready()
    await pass(10_000)
    expect([spoke, back.sentOf('chief.say')]).toEqual([[], []])
  })

  // 2026-12-30, a port that gave too little took the Pro down again and again, forty times over.
  it('and not again where it went once more before its microphone was open', async () => {
    const { plug } = deskOf(), said: number[] = []
    let pro = plug()
    pro.control('talk')
    pro.pro.close()
    for (let i = 0; i < 3; i++) {
      await pass(4_000)
      pro = plug()
      pro.plays = false
      await pro.pro.ready()
      await pass(500)
      said.push(pro.sentOf('chief.say').length)
      pro.pro.close()
    }
    expect(said).toEqual([1, 0, 0])
  })

  it.each<[string, (all: ReturnType<typeof deskOf>) => Promise<FakePro>]>([
    ['after longer than anybody waits', async ({ plug }) => { const pro = plug(); pro.control('talk'); pro.pro.close(); await pass(15_001); return plug() }],
    ['with no talk cut off', async ({ plug }) => { plug().pro.close(); return plug() }],
    ['when the talk was over before', async ({ plug }) => { const pro = plug(); pro.control('talk'); pro.control('over', { by: 'tap' }); pro.pro.close(); return plug() }],
    ['when it is another Pro', async ({ plug }) => { const pro = plug(); pro.control('talk'); pro.pro.close(); const other = plug(); other.port.mac = 'pro-2'; return other }],
    ['when it was set quiet or is dark', async ({ plug }) => { const pro = plug(); pro.control('talk'); pro.pro.close(); const back = plug(); back.pro.sleep(true); return back }],
  ])('says nothing %s', async (_name, comesBack) => {
    const all = deskOf()
    const spoke = texts(all.deps)
    const back = await comesBack(all)
    await back.pro.ready()
    await pass(2_000)
    expect([spoke, back.sentOf('chief.say')]).toEqual([[], []])
  })
})

describe('what is heard right', () => {
  it('is what waits, the decision they talk about first: one Chief speaks of, or one they tapped, until the talk is over', async () => {
    const { desk, plug } = deskOf()
    const pro = plug()
    const rows: ChiefRow[] = [{ id: 'd1', topic: 'Phone prices', agent: 'desk plants', options: ['Take them', 'Ask for less'] }, { id: 'd2', topic: 'The label', agent: 'Porch', options: ['Keep it'] }]
    const waits = () => desk.waits.map(({ id }) => id)
    desk.list(rows)
    await settled()
    expect(desk.waits).toEqual(rows)
    // The options are for hearing alone: a Pro is told of none.
    expect(pro.sentOf('chief.list').flatMap(({ items }) => items)).toEqual([{ id: 'd1', topic: 'Phone prices', agent: 'desk plants' }, { id: 'd2', topic: 'The label', agent: 'Porch' }])
    desk.say(clip({ about: 'd2' }))
    await settled()
    expect(waits()).toEqual(['d2', 'd1'])
    pro.control('over', { by: 'silence' })
    expect(waits()).toEqual(['d1', 'd2'])
    pro.control('next', { decision: 'd2' })
    expect(waits()).toEqual(['d2', 'd1'])
  })

  it('and what the transcriber doubts of it is told with the words, at a pause and at the end, where there is any', () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    pro.pro.begun()
    pro.words = { text: 'Trouble label on clock', behindMs: 450, listenedMs: 0, isFinal: true, unsure: ['Trouble', 'clock'] }
    pro.control('pause')
    const known = pro.pro.ended()
    const told = lines.length
    expect(lines.slice(-2)).toEqual([{ perhaps: { id: expect.any(String), text: 'Trouble label on clock', silentMs: 450, unsure: ['Trouble', 'clock'] } },
      { heard: { id: expect.any(String), text: 'Trouble label on clock', ms: 0, unsure: ['Trouble', 'clock'] } }])
    pro.pro.heard('Trouble label on clock', 300, known, ['clock'])
    expect(lines).toHaveLength(told)
    pro.pro.heard('Keep the label.', 300, undefined, [])
    expect(lines.at(-1)).toEqual({ heard: { id: expect.any(String), text: 'Keep the label.', ms: 300 } })
  })

  it('nor is a word doubted that it was sure of once it had listened on', () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    pro.pro.begun()
    pro.words = { text: 'Keep the label', behindMs: 450, listenedMs: 0, isFinal: false, unsure: ['label'] }
    pro.control('pause')
    pro.words = { text: 'Keep the label.', behindMs: 450, listenedMs: 0, isFinal: true, unsure: [] }
    pro.pro.listened()
    pro.pro.ended()
    expect(lines.slice(-2)).toEqual([{ perhaps: { id: expect.any(String), text: 'Keep the label', silentMs: 450, unsure: ['label'] } },
      { heard: { id: expect.any(String), text: 'Keep the label', ms: 0 } }])
  })
})

// Chief talked with the room for five minutes: how loud a sentence was tells theirs from it, beside its words.
describe('how loud what they said was', () => {
  const loudness = (lines: ChiefLine[]) => lines.flatMap((line): Array<[string, number | undefined]> =>
    'perhaps' in line ? [[line.perhaps.text, line.perhaps.loud]] : 'heard' in line ? [[line.heard.text, line.heard.loud]] : [])

  it('goes with its words, at a pause and at the end', () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    const says = (text: string, atPause: number, atEnd: number) => {
      pro.pro.begun()
      pro.words = { text, behindMs: 100, listenedMs: 0, isFinal: false, unsure: [] }
      pro.loud = atPause
      pro.control('pause')
      pro.pro.recorded(true)
      pro.pro.heard(text, 300, pro.pro.ended(), [], false, atEnd)
    }
    says('Keep the label.', -25.1, -24)
    expect(loudness(lines)).toEqual([['Keep the label.', -25.1], ['Keep the label.', -24]])
  })

  it('is told of words that were sure at the pause, and is left out where it is not known or nothing was said', () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    pro.pro.begun()
    pro.words = { text: 'Yes.', behindMs: 100, listenedMs: 0, isFinal: true, unsure: [] }
    pro.loud = -21
    pro.control('pause')
    pro.pro.recorded(true)
    pro.pro.ended()
    pro.pro.begun()
    pro.pro.recorded(true)
    pro.pro.heard('No.', 300)
    pro.pro.heard('', 300, undefined, [], false, -30)
    expect(lines.flatMap((line) => 'heard' in line ? [line.heard] : [])).toEqual([
      { id: expect.any(String), text: 'Yes.', ms: 0, loud: -21 }, { id: expect.any(String), text: 'No.', ms: 300 }, { id: expect.any(String), text: '', ms: 300 }])
  })

  // Their last words were made out 0.26 s behind the shut microphone, nearly always the same as at the pause (2027-01-01).
  describe('a question is told as it was at the pause, for the last words not to be waited for', () => {
    const ends = (text: string, last: string, { asks, calls, unsure = [], goesOn }: { asks?: true; calls?: true; unsure?: string[]; goesOn?: true } = {}): Array<[string, string]> => {
      const { desk, lines, plug } = deskOf(), pro = plug()
      pro.pro.begun()
      pro.words = { text, behindMs: 100, listenedMs: 0, isFinal: false, unsure }
      pro.control('pause')
      pro.pro.listened()
      const { id } = lines.flatMap((line) => 'perhaps' in line ? [line.perhaps] : []).at(-1)!
      desk.through(id, { ready: true, ...(asks && { asks }) })
      if (calls) desk.through(id, { ready: true, asks: false })
      if (goesOn) pro.control('resume')
      pro.pro.recorded(true)
      const known = pro.pro.ended()
      const atOnce = lines.flatMap((line) => 'heard' in line ? [line.heard.text] : [])
      pro.pro.heard(last, 260, known)
      expect(new Set(lines.flatMap((line) => 'heard' in line ? [line.heard.id] : [])).size).toBe(1)
      marks = lines.flatMap((line) => 'heard' in line ? [line.heard.mayChange ? 'may change' : 'is so'] : 'sure' in line ? [line.sure.id === id ? 'sure' : 'another'] : [])
      return [['at once', atOnce.join()], ['in all', lines.flatMap((line) => 'heard' in line ? [line.heard.text] : []).join(' | ')]]
    }
    /** What Chief was told of whether its last words may still be others. */
    let marks: string[]
    it('and the same words behind it are nothing new', () => {
      expect(ends('How is the page?', 'How is the page?', { asks: true })).toEqual([['at once', 'How is the page?'], ['in all', 'How is the page?']])
      expect(marks).toEqual(['may change', 'sure'])
    })
    it('and other words are told by the same id', () => {
      expect(ends('How is the page?', 'How is the stage?', { asks: true })).toEqual([['at once', 'How is the page?'], ['in all', 'How is the page? | How is the stage?']])
      expect(marks).toEqual(['may change', 'is so'])
    })
    it.each<[string, Parameters<typeof ends>[2]]>([['not once its answer calls a tool', { asks: true, calls: true }], ['not where Chief does not say that it is a question alone', {}], ['nor with a word in it that is doubted', { asks: true, unsure: ['page'] }], ['nor where a sound came behind it', { asks: true, goesOn: true }]])('%s', (_, how) => {
      expect(ends('How is the page?', 'How is the page?', how)).toEqual([['at once', ''], ['in all', 'How is the page?']])
      expect(marks).toEqual(['is so'])
    })
  })

  // Soft words of the room were known at the pause and left, and the news begun behind them: made out once more as fewer words 0.25 s later, they cut it, and it was told nowhere (2027-01-02).
  it.each([['fewer', 'on the table over there', true], ['others', 'we could take the train', true], ['none that were known', 'we could take the train', false]])('the same recording made out once more, as %s, cuts no news that was begun since', async (_, text, isKnown) => {
    const { desk, lines, plug } = deskOf(), pro = plug()
    pro.control('talk'); pro.pro.begun()
    pro.words = { text: 'and the plates are on the table over there', behindMs: 100, listenedMs: 0, isFinal: true, unsure: [] }
    pro.control('pause'); pro.pro.recorded(true)
    const known = pro.pro.ended(), { id } = lines.flatMap((line) => 'heard' in line ? [line.heard] : []).at(-1)!
    pro.thinking = false; pro.pro.end(false, id)
    expect(desk.say(clip({ id: 77, news: true }))).toBe(true)
    pro.pro.heard(text, 300, isKnown ? known : undefined)
    await settled()
    expect(lines.filter((line) => 'said' in line)).toEqual([{ said: { id: 77, ok: isKnown } }])
    // Chief is told of it as ever, and knows whether it brings anything.
    expect(lines.flatMap((line) => 'heard' in line ? [line.heard.text] : []).at(-1)).toBe(text)
  })

  // One "Yes." said, then made out as "Yes. Yes.": the order that it let go went to its agent twice (2026-12-31).
  it('is told no second time of words that were known and are only made out over again; of any other it is, by the same id', () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    /** What Chief hears of one recording: known as it ended, then made out. */
    const hears = (sure: string, text: string): string[] => {
      lines.length = 0
      pro.pro.begun()
      pro.words = { text: sure, behindMs: 100, listenedMs: 0, isFinal: true, unsure: [] }
      pro.control('pause')
      pro.pro.recorded(true)
      pro.pro.heard(text, 300, pro.pro.ended())
      return lines.flatMap((line) => 'heard' in line ? [line.heard.text] : [])
    }
    expect(hears('Yes.', 'Yes. Yes.')).toEqual(['Yes.'])
    expect(hears('Yes, please.', 'Yes please, yes, please. Yes please')).toEqual(['Yes, please.'])
    expect(hears('Yes.', 'Yes. But not today.')).toEqual(['Yes.', 'Yes. But not today.'])
    // By the same id: Chief knows by that what it did already.
    expect(new Set(lines.flatMap((line) => 'heard' in line ? [line.heard.id] : [])).size).toBe(1)
    expect(hears('Yes.', 'Yesterday.')).toEqual(['Yes.', 'Yesterday.'])
    expect(hears('Yes.', 'Yes. No.')).toEqual(['Yes.', 'Yes. No.'])
  })

  it('is each recording\'s own: a word made out late has not the next one\'s', () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    pro.pro.begun()
    pro.pro.recorded(true)
    pro.pro.listensOn()
    pro.pro.begun()
    pro.words = { text: 'And the label?', behindMs: 100, listenedMs: 0, isFinal: false, unsure: [] }
    pro.loud = -18
    pro.control('pause')
    pro.pro.heard('Hello?', 1_200, undefined, [], true, -22)
    expect(loudness(lines)).toEqual([['And the label?', -18], ['Hello?', -22]])
  })
})

describe('a word made out while they speak', () => {
  it('is told to the Pro each time there is more of it: its own ear misses a low voice, and would end it after its first word', async () => {
    const { plug } = deskOf()
    const pro = plug()
    pro.pro.begun()
    const told = (text: string): number => { pro.words = { text, behindMs: 100, listenedMs: 0, isFinal: false, unsure: [] }; pro.pro.listened(); return pro.sentOf('chief.heard').length }
    expect(['Yes', 'Yes, but', 'Yes, but not', 'yes but not', 'Yes, but not.', 'Yes, but not in Europe'].map(told)).toEqual([1, 2, 3, 3, 3, 4])
  })

  it('and once more in each recording, at its first', async () => {
    const { plug } = deskOf()
    const pro = plug()
    pro.pro.begun()
    pro.pro.listened()
    pro.words = { text: '', behindMs: 100, listenedMs: 0, isFinal: true, unsure: [] }
    pro.pro.listened()
    expect(pro.sentOf('chief.heard')).toEqual([])
    pro.words = { text: 'Stop', behindMs: 100, listenedMs: 0, isFinal: false, unsure: [] }
    pro.pro.listened()
    pro.pro.listened()
    expect(pro.sentOf('chief.heard')).toEqual([{ t: 'chief.heard' }])
    pro.words = undefined
    pro.pro.heard('Stop.', 300)
    pro.pro.begun()
    pro.words = { text: 'Bye', behindMs: 100, listenedMs: 0, isFinal: false, unsure: [] }
    pro.pro.listened()
    expect(pro.sentOf('chief.heard')).toHaveLength(2)
  })

  // In an office every recording has a voice in it, and what was in it is known a second or two later.
  it('or none, and by then Chief says what answers the words before it: that goes on', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    pro.plays = false
    pro.control('talk')
    pro.pro.begun()
    pro.pro.listensOn()
    pro.pro.begun()
    pro.pro.heard('What waits?', 1_200, undefined, [], true)
    expect(desk.say(clip({ id: 5, answers: lines.flatMap((line) => 'heard' in line ? [line.heard.id] : [])[0] }))).toBe(true)
    await pass(100)
    pro.frames.length = lines.length = 0
    pro.pro.heard('', 1_900)
    await pass(100)
    // Told, as every note is. The light speaks: it is not told to listen.
    expect(lines).toEqual([{ heard: { id: expect.any(String), text: '', ms: 1_900 } }])
    expect(pro.sentOf('chief.end')).toEqual([])
    pro.say({ t: 'chief.played', id: 5, ok: true })
    await pass(0)
    expect(lines.at(-1)).toEqual({ said: { id: 5, ok: true } })
  })

  // A tap on the microphone ends a recording that had only a sound in it, and the talk with it.
  it('or none: a talk that the Pro ends by that tap is over once, after the answer to it', async () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    pro.control('talk')
    pro.pro.begun()
    pro.pro.recorded()
    pro.pro.heard('', 300)
    expect(pro.sentOf('chief.end')).toEqual([{ t: 'chief.end' }])
    pro.control('over', { by: 'tap' })
    pro.control('over', { by: 'tap' })
    expect(lines.filter((line) => 'over' in line)).toEqual([{ over: 'tap' }])
    // And its cable is told that it is free, which holds what does not belong to a talk.
    expect(pro.overs).toBe(1)
  })
})

// The Pro's own ear hears a voice all the time there, so a sentence never ended: they waited 12 s in silence (2026-12-29). The words
// end it, as the recognizer says how far it has listened.
// They were cut off in the middle of what they said (2026-12-30): a second without a word ended whatever they were saying, and half a question was answered. No length of
// silence tells whether somebody is through. Their words do, and Chief's model reads in them how likely it is.
describe('how long they are waited for as they stop', () => {
  const HALF = 'Did the shop put the new photo on the page so'
  const perhaps = (lines: ChiefLine[]) => lines.flatMap((line) => 'perhaps' in line ? [line.perhaps] : [])
  const recording = (all = deskOf(), pro = all.plug()) => {
    pro.control('talk')
    pro.talks = 'chief'
    pro.pro.begun()
    return { ...all, pro }
  }
  /** Their last sound was now. A quarter of a second later the recognizer has all of it, and 0.45 s after it the Pro tells of the pause. */
  const stops = async (pro: FakePro, text: string) => {
    const at = performance.now()
    await pass(250)
    pro.words = { text, behindMs: 250, listenedMs: at, isFinal: true, unsure: [] }
    pro.pro.listened()
    await pass(200)
    pro.told.length = 0
    pro.control('pause')
    return at
  }
  /** What the Pro was told since, and how long they had been silent by then. */
  const since = (pro: FakePro, at: number) => pro.told.map(([when, what]) => [Math.round(when - at), what])
  const over = (pro: FakePro, at: number) => since(pro, at).filter(([, what]) => what === 'over').map(([ms]) => ms)

  // Eleven words, so five breaths longer than the least.
  it.each([[1, 2_125], [0.5, 2_125]])('through by %s, and Chief has what comes next: it is over after %s ms of silence', async (chance, ms) => {
    const { desk, lines, pro } = recording(), at = await stops(pro, HALF)
    await pass(300)
    desk.through(perhaps(lines)[0]!.id, { chance })
    desk.through(perhaps(lines)[0]!.id, { ready: true })
    await pass(7_000)
    expect(over(pro, at)).toEqual([ms])
  })

  it('the way to its voice is opened at each of their pauses, before there is anything to say', async () => {
    const opens = vi.fn(async () => {}), all = deskOf({ voice: async () => ({ ...voiceOf(), opens }) }), { pro } = recording(all)
    await pass(1_000)
    expect(opens).not.toHaveBeenCalled()
    await stops(pro, HALF)
    await pass(1)
    expect(opens).toHaveBeenCalledTimes(1)
    pro.control('resume')
    opens.mockRejectedValueOnce(new Error('away'))
    await stops(pro, `${HALF} I can look at it?`)
    await pass(1)
    expect(opens).toHaveBeenCalledTimes(2)
  })

  // No clock cuts off whoever is in the middle of a sentence: it is read again as the silence grows, and that tells.
  it.each([[5_000], [12_000], [undefined]])('in the middle: held until it reads as all of it after %s ms, or for fourteen seconds', async (through) => {
    const { desk, lines, pro } = recording(), at = await stops(pro, HALF), { id } = perhaps(lines)[0]!
    desk.through(id, { ready: true })
    for (const ms of [500, 1_500, 3_000, 5_000, 8_000, 12_000]) {
      await pass(at + ms + 420 - performance.now())
      desk.through(id, { chance: ms === through ? 0.9 : 0.02 })
    }
    await pass(6_000)
    expect(over(pro, at)).toEqual([through === undefined ? 14_000 : through + 420])
    const holds = since(pro, at).filter(([, what]) => what === 'hold').map(([ms]) => ms as number)
    holds.slice(1).forEach((ms, i) => expect(ms - holds[i]!).toBeLessThanOrEqual(250))
  })

  it('the model goes away in the middle of it: over five seconds after its next word was due', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, HALF)
    await pass(at + 1_900 - performance.now())
    desk.through(perhaps(lines)[0]!.id, { chance: 0.02 })
    await pass(12_000)
    expect(over(pro, at)).toEqual([8_000])
  })

  // Nothing is won by shutting it before he can answer, and they may go on (2026-12-30).
  it.each([[1_000, 1_985], [2_400, 2_400], [2_900, 2_900], [undefined, 3_000]])('a whole sentence: Chief has what comes next after %s ms, and the microphone is open for %s', async (ready, ms) => {
    const { desk, lines, pro } = recording(), at = await stops(pro, 'Did the shop put the photo up?')
    await pass(200)
    desk.through(perhaps(lines)[0]!.id, { chance: 1 })
    if (ready !== undefined) {
      await pass(at + ready - performance.now())
      desk.through(perhaps(lines)[0]!.id, { ready: true })
    }
    await pass(7_000)
    expect(over(pro, at)).toEqual([ms])
  })

  // Who has said much has more to say, and takes longer to find it (2026-12-31).
  it.each([[4, 1_950, 3_000], [20, 2_440, 3_000], [35, 2_965, 3_000], [60, 3_400, 3_400]])('%s words: open for %s ms where Chief has what comes next, and for %s where not', async (count, ready, not) => {
    const text = `${Array.from({ length: count }, (_, i) => `word${i}`).join(' ')}.`
    for (const [isReady, ms] of [[true, ready], [false, not]] as const) {
      const { desk, lines, pro } = recording(), at = await stops(pro, text)
      desk.through(perhaps(lines)[0]!.id, { chance: 1, ...(isReady && { ready: true as const }) })
      await pass(7_000)
      expect(over(pro, at)).toEqual([ms])
    }
  })

  it('a plain yes to a question of his is over a second after it, by this computer\'s word as all else is', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, 'Yes.')
    desk.through(perhaps(lines)[0]!.id, { ready: true, plain: true })
    await pass(200)
    desk.through(perhaps(lines)[0]!.id, { chance: 1 })
    await pass(6_000)
    expect(over(pro, at)).toEqual([1_050])
  })

  it('a second sentence that begins 1.8 s after the first is one with it, and what he had for the first is void', async () => {
    const { desk, lines, pro } = recording()
    await stops(pro, 'Did the shop put the photo up?')
    const [first] = perhaps(lines)
    desk.through(first!.id, { chance: 1, ready: true })
    await pass(1_800 + 100 - 450)
    pro.control('resume')
    await pass(700)
    expect(pro.told.some(([, what]) => what === 'over')).toBe(false)
    const at = await stops(pro, 'Did the shop put the photo up? I liked the old one.')
    desk.through(first!.id, { ready: true })
    desk.through(perhaps(lines).at(-1)!.id, { chance: 1 })
    await pass(6_000)
    expect(over(pro, at)).toEqual([3_000])
  })

  it('until then the microphone is held open, each time well before the Pro would shut it: half a second after it was last told', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, HALF)
    await pass(300)
    desk.through(perhaps(lines)[0]!.id, { chance: 0 })
    await pass(7_000)
    const told = since(pro, at)
    expect(told[0]).toEqual([700, 'hold'])
    expect(told.at(-1)).toEqual([6_500, 'over'])
    told.slice(1).forEach(([ms], i) => expect((ms as number) - (told[i]![0] as number)).toBeLessThanOrEqual(250))
    expect(told.slice(0, -1).every(([, what]) => what === 'hold')).toBe(true)
  })

  it('a reading that is not there yet, or never comes, counts as neither: two and a half seconds; one that comes late counts from when they stopped', async () => {
    const none = recording(), first = await stops(none.pro, HALF)
    none.desk.through(perhaps(none.lines)[0]!.id, { ready: true })
    await pass(6_000)
    expect(over(none.pro, first)).toEqual([2_550])
    const late = recording(), at = await stops(late.pro, 'What waits for me?')
    late.desk.through(perhaps(late.lines)[0]!.id, { ready: true })
    await pass(1_750)
    expect(over(late.pro, at)).toEqual([])
    late.desk.through(perhaps(late.lines)[0]!.id, { chance: 1 })
    await pass(6_000)
    expect(over(late.pro, at)).toEqual([2_200])
  })

  it('they go on: the Pro hears that itself and is not held, what was read is void, and the next pause is read anew', async () => {
    const { desk, lines, pro } = recording()
    await stops(pro, HALF)
    const [half] = perhaps(lines)
    desk.through(half!.id, { chance: 0 })
    await pass(2_500)
    pro.told.length = 0
    pro.control('resume')
    await pass(900)
    expect(pro.told).toEqual([])
    const at = await stops(pro, `${HALF} I can look at it?`)
    const whole = perhaps(lines).at(-1)!
    expect([whole.text, whole.id === half!.id]).toEqual([`${HALF} I can look at it?`, false])
    // Of the words before it, and too late.
    desk.through(half!.id, { chance: 0 })
    await pass(200)
    desk.through(whole.id, { chance: 1, ready: true })
    await pass(6_000)
    expect(over(pro, at)).toEqual([2_300])
  })

  it('a hum as they think is no word: they are waited for as long again from there, and nothing is read twice', async () => {
    const { desk, lines, pro } = recording()
    await stops(pro, HALF)
    desk.through(perhaps(lines)[0]!.id, { chance: 0 })
    await pass(2_000)
    pro.control('resume')
    await pass(400)
    // Its last sound was then.
    const at = performance.now()
    await pass(450)
    pro.told.length = 0
    pro.control('pause')
    // Chief's count goes on.
    for (const _ of [3_000, 5_000]) { desk.through(perhaps(lines)[0]!.id, { chance: 0 }); await pass(2_000) }
    expect(over(pro, at)).toEqual([])
    desk.through(perhaps(lines)[0]!.id, { chance: 1, ready: true })
    expect(over(pro, at)).toEqual([4_450])
    expect(perhaps(lines)).toHaveLength(1)
  })

  it('they go on in a lower voice: its first word has the time it takes to be made out, however long they had been silent', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, HALF)
    desk.through(perhaps(lines)[0]!.id, { chance: 0 })
    for (const second of [1, 2, 3]) {
      await pass(at + second * 1_000 + 700 - performance.now())
      pro.words = { ...pro.words!, behindMs: 700, listenedMs: at + second * 1_000 }
      pro.pro.listened()
    }
    pro.told.length = 0
    pro.control('resume')
    await pass(1_000)
    expect(over(pro, at)).toEqual([])
    pro.words = { text: `${HALF} I`, behindMs: 300, listenedMs: at + 4_400, isFinal: false, unsure: [] }
    pro.pro.listened()
    expect(pro.told.at(-1)![1]).toBe('word')
  })

  // By itself a Pro that hears somebody shuts it four seconds after the last word that it was told of, should the recognizer hang.
  it('while the Pro hears a voice, and no word of it is made out yet, it is told as well, now and then: never does it wait four seconds', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, HALF)
    desk.through(perhaps(lines)[0]!.id, { chance: 0 })
    pro.control('resume')
    pro.told.length = 0
    await pass(at + 4_600 - performance.now())
    expect(pro.told.map(([, what]) => what)).toEqual(['hold', 'hold'])
    // Nor as they speak on for minutes: there each word tells it.
    let text = HALF
    pro.told.length = 0
    for (let i = 0; i < 20; i++) {
      pro.words = { text: text += ' word', behindMs: 250, listenedMs: performance.now() - at, isFinal: false, unsure: [] }
      pro.pro.listened()
      await pass(1_200)
    }
    expect(pro.told.every(([, what]) => what === 'word')).toBe(true)
  })

  it('nor does that first word end it where they had hummed and thought for longer than anybody is waited for', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, HALF)
    desk.through(perhaps(lines)[0]!.id, { chance: 0 })
    const looks = async (until: number) => {
      while (performance.now() + 1_000 <= at + until) {
        await pass(1_000)
        pro.words = { ...pro.words!, behindMs: 700, listenedMs: performance.now() - 700 }
        pro.pro.listened()
      }
      await pass(at + until - performance.now())
    }
    const reads = () => desk.through(perhaps(lines)[0]!.id, { chance: 0 })
    for (const hums of [2_000, 5_000]) {
      await looks(hums)
      pro.control('resume')
      await pass(800)
      pro.control('pause')
      reads()
    }
    await looks(8_000)
    expect(over(pro, at)).toEqual([])
    pro.told.length = 0
    pro.control('resume')
    await looks(9_500)
    reads()
    expect(over(pro, at)).toEqual([])
    // Nobody said a word there: it was no voice of theirs, and they had stopped long ago.
    await looks(24_000)
    expect(over(pro, at)).toHaveLength(1)
  })

  /** The Pro hears a sound, or its end: how far behind that the recognizer is shows then. */
  const sounds = (pro: FakePro, op: 'pause' | 'resume') => { pro.words = { ...pro.words!, behindMs: performance.now() - pro.words!.listenedMs }; pro.control(op) }
  // "Tell Shop to draft a two-word sign for our Saturday market." was known to be whole, and each sound in the room had them waited for anew: 10.2 s (2026-12-31).
  it.each([['now and then', 700, 300, 3_300], ['all the time', 150, 550, 3_700]])('sounds in the room, %s, with no word in them, hold what is whole open no longer than it takes to know that of the last before its time', async (_, quiet, loud, most) => {
    const { desk, lines, pro } = recording(), at = await stops(pro, 'Tell the shop to paint the sign.')
    desk.through(perhaps(lines)[0]!.id, { chance: 1, ready: true })
    // As the recognizer tells of a second without a word (voiceStream.ts).
    const looks = setInterval(() => { const { listenedMs } = pro.words!; if (performance.now() - listenedMs < 1_700) return; pro.words = { ...pro.words!, behindMs: performance.now() - listenedMs - 1_000, listenedMs: listenedMs + 1_000 }; pro.pro.listened() }, 50)
    for (let i = 0; i < 10; i++) {
      await pass(quiet)
      sounds(pro, 'resume')
      await pass(loud + 450)
      sounds(pro, 'pause')
    }
    clearInterval(looks)
    expect(over(pro, at)[0]).toBeGreaterThanOrEqual(1_950)
    expect(over(pro, at)[0]).toBeLessThanOrEqual(most)
  })
  it('and the log has when his answer was there, when the microphone was told to close, and the last sound: how long it was, and how much of a voice may be in it', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, 'Tell the shop to paint the sign.'), wait = (ms: number) => pass(at + ms - performance.now())
    pro.voiced = () => 120
    desk.through(perhaps(lines)[0]!.id, { chance: 1 })
    await wait(1_000)
    desk.through(perhaps(lines)[0]!.id, { ready: true })
    await wait(2_100)
    pro.pro.recorded(true)
    expect(pro.logged.at(-1)).toMatch(/ready=1000ms told=19\d\dms sounds=0$/)
    const other = recording(), again = await stops(other.pro, 'Tell the shop to paint the sign.')
    other.pro.voiced = () => 120
    other.desk.through(perhaps(other.lines)[0]!.id, { chance: 1, ready: true })
    await pass(again + 1_200 - performance.now())
    sounds(other.pro, 'resume')
    await pass(600)
    sounds(other.pro, 'pause')
    other.pro.pro.recorded(true)
    expect(other.pro.logged.at(-1)).toMatch(/told=- sounds=1 last=1200ms long=150ms voiced=120ms$/)
  })
  // Behind a knock in the room the microphone had stayed open for 2.4 s, until the recognizer was known to have listened to a second without a word (2027-01-01).
  const knock = async (isBehind = 0, farMs = 0) => {
    const { desk, lines, pro } = recording(), at = await stops(pro, 'Tell the shop to paint the sign.'), wait = (ms: number) => pass(at + ms - performance.now())
    desk.through(perhaps(lines)[0]!.id, { chance: 1, ready: true })
    // The sound goes on coming, [isBehind] late, and nothing is told of it.
    const comes = setInterval(() => { pro.words = { ...pro.words!, ...(farMs && { farMs }), behindMs: performance.now() - isBehind - pro.words!.listenedMs } }, 50)
    await wait(1_500)
    pro.control('resume')
    await wait(2_050)
    pro.control('pause')
    return { pro, lines, at, wait, ends: () => { clearInterval(comes); return over(pro, at)[0] } }
  }
  it('a short sound holds it no longer than a word in it takes to be told', async () => {
    const { wait, ends } = await knock()
    await wait(5_000)
    const ended = ends()
    expect(ended).toBeGreaterThanOrEqual(1_600 + 1_300)
    expect(ended).toBeLessThanOrEqual(1_600 + 1_450)
  })
  it('a soft "But..." in it, told as late as it can be, is waited for', async () => {
    const { pro, wait, ends } = await knock()
    await wait(1_600 + 1_250)
    pro.words = { ...pro.words!, text: 'Tell the shop to paint the sign. But', behindMs: 100, listenedMs: performance.now() - 100 }
    pro.pro.listened()
    await wait(3_600)
    expect(ends()).toBeUndefined()
  })
  it.each([['the sound reaches this computer late', 500, 0], ['the recognizer is far away', 0, 400]])('and where %s, so much longer', async (_, isBehind, farMs) => {
    const { wait, ends } = await knock(isBehind, farMs)
    await wait(1_600 + 1_700)
    expect(ends()).toBeUndefined()
  })
  it('and where one of them was their voice, its first word is waited for', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, 'Tell the shop to paint the sign.'), look = (text = pro.words!.text) => { pro.words = { ...pro.words!, text, behindMs: 250, listenedMs: performance.now() - 250 }; pro.pro.listened() }
    desk.through(perhaps(lines)[0]!.id, { chance: 1, ready: true })
    await pass(at + 1_000 - performance.now())
    sounds(pro, 'resume')
    await pass(600)
    sounds(pro, 'pause')
    await pass(at + 1_800 - performance.now())
    sounds(pro, 'resume')
    await pass(at + 2_400 - performance.now())
    look()
    await pass(at + 3_400 - performance.now())
    expect(over(pro, at)).toEqual([])
    look('Tell the shop to paint the sign. And the door.')
    expect(perhaps(lines).length).toBe(1)
    await pass(500)
    expect(over(pro, at)).toEqual([])
  })

  it.each<[string, ChiefRead, ChiefRead]>([['Chief has what comes next', { chance: 1 }, { ready: true }], ['it reads as whole', { chance: 0.1, ready: true }, { chance: 1 }]])('nor is who was going on as %s cut off by that', async (_, first, then) => {
    const { desk, lines, pro } = recording(), at = await stops(pro, 'Tell the shop to paint the sign.'), { id } = perhaps(lines)[0]!
    desk.through(id, first)
    await pass(at + 2_200 - performance.now())
    sounds(pro, 'resume')
    await pass(200)
    desk.through(id, then)
    pro.words = { ...pro.words!, behindMs: 700, listenedMs: performance.now() - 700 }
    pro.pro.listened()
    await pass(600)
    expect(over(pro, at)).toEqual([])
  })

  it('a voice that is back in the very moment in which it would have ended keeps it open, and is over itself where no word comes of it', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, 'Did the shop put the photo up?')
    desk.through(perhaps(lines)[0]!.id, { chance: 1, ready: true, plain: true })
    await pass(at + 1_040 - performance.now())
    pro.words = { ...pro.words!, behindMs: 1_040 }
    pro.control('resume')
    for (const second of [2, 3, 4]) {
      await pass(at + second * 1_000 - performance.now())
      pro.words = { ...pro.words!, behindMs: 700, listenedMs: performance.now() - 700 }
      pro.pro.listened()
    }
    expect(over(pro, at)).toEqual([4_000])
  })

  it('a tap ends it at once, as ever, and nothing holds it open after that', async () => {
    const { desk, lines, pro } = recording()
    await stops(pro, HALF)
    desk.through(perhaps(lines)[0]!.id, { chance: 0 })
    await pass(1_000)
    pro.told.length = 0
    pro.control('last', { by: 'tap' })
    await pass(6_000)
    expect(pro.told).toEqual([])
  })

  it.each<[string, (pro: FakePro) => void]>([
    ['is over', (pro) => { pro.pro.recorded(true); pro.talks = undefined }], ['is taken back', (pro) => { pro.pro.dropped(); pro.talks = undefined }],
    ['went with its cable', (pro) => { pro.pro.close() }], ['is over with the talk', (pro) => { pro.pro.leaves() }], ['is followed by the next', (pro) => { pro.pro.begun() }],
  ])('nor is the Pro told a thing of a recording that %s', async (_, ends) => {
    const { pro } = recording()
    await stops(pro, HALF)
    await pass(500)
    ends(pro)
    pro.told.length = 0
    await pass(6_000)
    expect(pro.told).toEqual([])
  })

  it('a room in which nobody has said a word yet is not held open', async () => {
    const quiet = recording()
    quiet.pro.words = { text: '', behindMs: 0, listenedMs: 0, isFinal: true, unsure: [] }
    quiet.pro.control('pause')
    await pass(6_000)
    expect(quiet.pro.told).toEqual([])
  })

  it('a word that is made out only after the pause has the same time after it: the Pro counts from there too', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, 'Did the shop put')
    await pass(400)
    pro.words = { text: 'Did the shop put the photo up?', behindMs: 0, listenedMs: at + 850, isFinal: true, unsure: [] }
    pro.pro.listened()
    desk.through(perhaps(lines).at(-1)!.id, { chance: 1 })
    await pass(6_000)
    // Told at 850, and said half a second before that.
    expect(since(pro, at).filter(([, what]) => what === 'word')).toEqual([[850, 'word']])
    expect(over(pro, at)).toEqual([350 + 3_000])
  })

  // A word that nobody had said stood there first, and the recognizer put theirs in its place: "Yes." was waited for for 10.7 s (2027-01-02).
  it.each([['The chart so', 'longer'], ['Yeah so', 'as long by itself'], ['Uh', 'shorter']])('the recognizer puts “Yes.” in the place of %j, which is %s: that is what is read, and waited for', async (stray) => {
    const { desk, lines, pro } = recording()
    await stops(pro, stray)
    await pass(300)
    desk.through(perhaps(lines).at(-1)!.id, { chance: 0.1 })
    await pass(900)
    pro.control('resume')
    await pass(300)
    const at = await stops(pro, 'Yes.'), its = perhaps(lines).at(-1)!
    expect(its.text).toBe('Yes.')
    await pass(300)
    desk.through(its.id, { chance: 1 })
    desk.through(its.id, { ready: true, plain: true })
    await pass(13_000)
    expect(over(pro, at)).toEqual([1_050])
  })

  it('nor do they begin their silence anew where nothing was said since: a word put right is read once more, and the time runs on', async () => {
    const { desk, lines, pro } = recording(), at = await stops(pro, 'When do the doors opened?'), [first] = perhaps(lines)
    await pass(300)
    desk.through(first!.id, { chance: 0.1 })
    pro.words = { ...pro.words!, text: 'When do the doors open?' }
    pro.pro.listened()
    const next = perhaps(lines).at(-1)!
    expect([next.text, next.silentMs, next.id === first!.id]).toEqual(['When do the doors open?', 750, false])
    desk.through(first!.id, { chance: 1, ready: true })
    expect(over(pro, at)).toEqual([])
    desk.through(next.id, { chance: 1, ready: true })
    await pass(6_000)
    expect(over(pro, at)).toEqual([1_950])
  })

  it('and what they say behind the word that was put there is theirs, however long the stray one was', async () => {
    const { lines, pro } = recording()
    await stops(pro, 'The chart so far')
    pro.control('resume')
    await pass(300)
    await stops(pro, 'Yes.')
    pro.control('resume')
    await pass(300)
    await stops(pro, 'Yes, both.')
    expect(perhaps(lines).map(({ text }) => text)).toEqual(['The chart so far', 'Yes.', 'Yes, both.'])
  })

  it('a mark or a capital that comes later is no other word: what was begun on it stands', async () => {
    const { lines, pro } = recording()
    await stops(pro, 'is the page ready')
    pro.words = { ...pro.words!, text: 'Is the page ready?' }
    pro.pro.listened()
    await pass(300)
    expect(perhaps(lines)).toHaveLength(1)
  })

  it('they take the talk over at another Pro: what is read of what they said at the first says nothing of what they say there', async () => {
    const { desk, lines, plug, pro } = recording()
    await stops(pro, HALF)
    const [half] = perhaps(lines), other = plug()
    other.talks = 'chief'
    other.pro.begun()
    pro.told.length = 0
    const at = await stops(other, 'What waits for me?')
    desk.through(half!.id, { chance: 0 })
    await pass(200)
    desk.through(perhaps(lines).at(-1)!.id, { chance: 0.9, ready: true })
    await pass(6_000)
    expect([pro.told, over(other, at)]).toEqual([[], [1_950]])
  })

  it('and the log has how likely it was, how long that took and how long they were waited for, and none of their words', async () => {
    const { desk, lines, pro } = recording()
    pro.voiced = () => 90
    await stops(pro, HALF)
    await pass(300)
    desk.through(perhaps(lines)[0]!.id, { chance: 0.125 })
    await pass(1_250)
    pro.control('resume')
    const at = await stops(pro, `${HALF} I can look at it?`)
    await pass(600 - (performance.now() - at - 450))
    pro.pro.recorded(true)
    expect(pro.logged.filter((line) => line.includes('through'))).toEqual(['chief: paused · through=0.13 read=1 silent=0.5s ready=- · went on after 2000ms · ready=- told=- sounds=1 last=2000ms long=- voiced=90ms', 'chief: paused · through=- read=0 silent=- ready=- · over after 1050ms · ready=- told=- sounds=0'])
    expect(pro.logged.join()).not.toMatch(/shop|photo/)
  })
})

// Three people far off who never paused undid each pause of theirs with a word: they got no answer to what they had asked (2026-12-30).
describe('others are heard farther off', () => {
  const perhapsIn = (lines: ChiefLine[]) => lines.flatMap((line) => 'perhaps' in line ? [line.perhaps] : []), asidesIn = (lines: ChiefLine[]) => lines.flatMap((line) => 'aside' in line ? [line.aside] : [])
  /** They asked it, near the Pro, and stopped then: told as by the Pro. */
  const asked = async (text = 'Is the page ready?') => {
    const all = deskOf(), pro = all.plug(), at = performance.now()
    pro.control('talk')
    pro.talks = 'chief'
    pro.pro.begun()
    pro.words = { text, behindMs: 200, listenedMs: 2_000, isFinal: true, unsure: [] }
    pro.pro.listened()
    await pass(450)
    pro.control('pause')
    pro.told.length = 0
    pro.isNear = false
    return { ...all, pro, at }
  }
  const adds = (pro: FakePro, more: string, listenedMs: number) => {
    pro.words = { text: `${pro.words!.text} ${more}`, behindMs: 200, listenedMs, isFinal: false, unsure: [] }
    pro.pro.listened()
  }
  const overAt = (pro: FakePro, at: number) => pro.told.filter(([, what]) => what === 'over').map(([ms]) => Math.round(ms - at))

  it('their words undo no pause and are in nothing that Chief gets: it is over as in a quiet room', async () => {
    const { desk, lines, pro, at } = await asked(), { id, text } = perhapsIn(lines)[0]!
    expect(text).toBe('Is the page ready?')
    desk.through(id, { chance: 1, ready: true })
    for (let i = 0; i < 9 && !overAt(pro, at).length; i++) {
      adds(pro, 'and she said', 2_600 + i * 300)
      await pass(150)
      const aside = asidesIn(lines).at(-1)!
      expect(aside).toMatchObject({ id, text: expect.stringMatching(/^and she said/) })
      desk.through(id, { aside: { n: aside.n, isTheirs: false } })
      await pass(150)
    }
    expect(overAt(pro, at)[0]).toBeGreaterThanOrEqual(1_950)
    expect(overAt(pro, at)[0]).toBeLessThanOrEqual(2_650)
    expect([pro.told.map(([, what]) => what).includes('word'), perhapsIn(lines)]).toEqual([false, [expect.objectContaining({ id })]])
    expect(pro.pro.theirs(true)(`${pro.words!.text} no way`)).toBe('Is the page ready?')
  })

  it('nor with no word from Chief on it: 0.7 s at most, and where what they said was whole it is dropped', async () => {
    const { desk, lines, pro, at } = await asked()
    desk.through(perhapsIn(lines)[0]!.id, { chance: 1, ready: true })
    await pass(1_300)
    adds(pro, 'and she said', 3_600)
    await pass(3_000)
    expect(overAt(pro, at)).toEqual([450 + 1_300 + 700])
    expect(pro.pro.theirs(true)(pro.words!.text)).toBe('Is the page ready?')
  })

  // Where the Pro hears a voice all the time their soft last words came with the look that would have ended it, and were dropped unasked.
  it.each([[true, 'Paint it Red please.'], [false, 'Paint it']])('in a room that is never quiet what was begun before it was over is asked about first: theirs %s', async (isTheirs, all) => {
    const { desk, lines, plug } = deskOf(), pro = plug(), hears = (text: string, listenedMs: number) => { pro.words = { text, behindMs: 250, listenedMs, isFinal: false, unsure: [] }; pro.pro.listened() }
    pro.control('talk')
    pro.talks = 'chief'
    pro.pro.begun()
    pro.isLoud = true
    hears('Paint it', 2_000)
    await pass(1_000)
    hears('Paint it', 3_000)
    desk.through(perhapsIn(lines)[0]!.id, { chance: 1, ready: true })
    pro.isNear = false
    await pass(1_000)
    hears('Paint it Red please.', 4_000)
    const isOver = () => pro.told.some(([, what]) => what === 'over')
    expect([isOver(), asidesIn(lines).map(({ text }) => text)]).toEqual([false, ['Red please.']])
    desk.through(perhapsIn(lines)[0]!.id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs } })
    await pass(100)
    expect([isOver(), pro.pro.theirs(true)(pro.words!.text)]).toEqual([!isTheirs, all])
  })

  it('they trail off themselves: it is in its place, told to the Pro, and they are waited for anew from there', async () => {
    const { desk, lines, pro, at } = await asked('And tell her that'), first = perhapsIn(lines)[0]!
    desk.through(first.id, { chance: 0.1, ready: true })
    await pass(1_000)
    adds(pro, 'it can wait.', 3_400)
    desk.through(first.id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs: true } })
    expect(pro.told.at(-1)![1]).toBe('hold')
    await pass(50)
    pro.pro.listened()
    const all = perhapsIn(lines).at(-1)!
    expect([all.text, all.id === first.id]).toEqual(['And tell her that it can wait.', false])
    desk.through(all.id, { chance: 1, ready: true })
    await pass(4_000)
    expect(overAt(pro, at)).toEqual([450 + 1_000 - 500 + 1_985])
    expect(pro.pro.theirs(true)(pro.words!.text)).toBe('And tell her that it can wait.')
  })

  // A short question read as half of one, and ten seconds of somebody farther off were taken for its rest, as nobody had told (2027-01-02).
  it('in the middle of something, with no word from Chief on it, what comes after a pause stays out, and is read back', async () => {
    const { desk, lines, pro } = await asked('And tell her that')
    desk.through(perhapsIn(lines)[0]!.id, { chance: 0.1 })
    adds(pro, 'it can wait.', 3_400)
    await pass(750)
    expect([perhapsIn(lines).map(({ text }) => text), pro.pro.theirs(true)(pro.words!.text), pro.pro.doubted()('And tell her that') !== undefined]).toEqual([['And tell her that'], 'And tell her that', true])
  })

  // A limit that they said softly behind a pause was missing in what is read back: 244 of 1,728 plays (2027-01-02).
  it.each([['And tell her that', 0.1], ['Tell Shop to open.', 1]] as const)('but what may limit it stays in, in doubt, with no word from Chief on it: behind "%s"', async (front, chance) => {
    for (const [rest, isIn] of [['but not today.', true], ['Only the first two.', true], ['not the prices.', true], ['except on Sunday.', true], ['unless it rains.', true], ['and only once.', true], ['and bring the big one.', chance < 1], ['nhưng hôm nay thì chưa.', true], ['trừ hai cái đầu.', true], ['chỉ hai cái thôi.', true], ['không phải hôm nay.', true], ['it can wait.', false], ['nothing much.', false], ['android is fine.', false]] as const) {
      const { desk, lines, pro } = await asked(front)
      desk.through(perhapsIn(lines)[0]!.id, { chance, ready: true })
      adds(pro, rest, 3_400)
      await pass(750)
      expect([rest, pro.pro.theirs(true)(pro.words!.text), pro.pro.doubted()(front) !== undefined]).toEqual([rest, isIn ? `${front} ${rest}` : front, true])
    }
  })
  it('and so does what goes on in one breath behind it, as the recognizer tells it word by word', async () => {
    const { desk, lines, pro } = await asked('And tell her that')
    desk.through(perhapsIn(lines)[0]!.id, { chance: 0.1 })
    adds(pro, 'but', 3_400); await pass(100); adds(pro, 'not today.', 3_700); await pass(750)
    expect([pro.pro.theirs(true)(pro.words!.text), pro.pro.doubted()('And tell her that') !== undefined]).toEqual(['And tell her that but not today.', true])
  })
  it('and is out where Chief says that it was another', async () => {
    const { desk, lines, pro } = await asked('And tell her that')
    desk.through(perhapsIn(lines)[0]!.id, { chance: 0.1 })
    adds(pro, 'but not today.', 3_400)
    await pass(100)
    desk.through(perhapsIn(lines)[0]!.id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs: false } })
    expect(pro.pro.theirs(true)(pro.words!.text)).toBe('And tell her that')
  })

  // An order stood whole, and what others said behind it was taken for theirs, each word of it on the strength of the one before: the microphone was open for 38.7 s, and nothing was answered (2027-01-01).
  /** They say it whole. From [from] ms on others talk, [every] so many ms, until [until]; of the first of it Chief says that it is theirs, and of the rest [then]. All that is made of it from there reads as [reads]. */
  const talkedOver = async ({ from = 1_200, every = 1_400, until = 30_000, then = null as boolean | null, reads = 0.02, isPause = true } = {}) => {
    const all = await asked('Tell Shop to print the menu.'), { desk, lines, pro, at } = all, told = new Set<number>(), read = new Set<string>([perhapsIn(lines)[0]!.id]), others = 'so the boat is out there and then he went up with all of them again because it was late'.split(' ')
    desk.through(perhapsIn(lines)[0]!.id, { chance: 1, ready: true })
    if (!isPause) pro.control('resume')
    for (let ms = 500, n = 0; ms < until && !overAt(pro, at).length; ms += 100) {
      await pass(100)
      if (ms >= from && (ms - from) % every === 0) adds(pro, others[n++ % others.length]!, 2_000 + ms)
      else if (ms % 500 === 0) { pro.words = { ...pro.words!, behindMs: pro.words!.behindMs + 500, listenedMs: 2_000 + ms }; pro.pro.listened() }
      for (const { id, n: nth } of asidesIn(lines)) if (!told.has(nth) && (told.size === 0 || then !== null)) { told.add(nth); desk.through(id, { aside: { n: nth, isTheirs: then ?? true } }) }
      for (const { id } of perhapsIn(lines)) if (!read.has(id)) { read.add(id); setTimeout(() => desk.through(id, { chance: reads, ready: true }), 600) }
    }
    return { over: overAt(pro, at)[0] ?? Infinity, theirs: pro.pro.theirs(true)(pro.words!.text), isDoubted: pro.pro.doubted()('Tell Shop to print the menu.') !== undefined }
  }
  it.each([[null, true], [null, false], [true, true], [true, false]])('an order that stands whole goes within a few seconds, whatever others say behind it: Chief has %j of the rest, the Pro tells a pause %s', async (then, isPause) => {
    const { over, theirs, isDoubted } = await talkedOver({ then, isPause })
    expect(over).toBeLessThanOrEqual(then ? 16_000 : 8_000)
    // What made a half of it was hardly theirs, and is left out; what nobody has read yet stays. It is read back first either way.
    expect([theirs, isDoubted]).toEqual([then && !isPause ? expect.stringMatching(/^Tell Shop to print the menu\. so the boat/) : 'Tell Shop to print the menu.', true])
  })
  it('who leans back and goes on softly behind it is heard to the end', async () => {
    for (const reads of [0.02, 1]) {
      const { desk, lines, pro, at } = await asked('Tell Shop to print the menu.'), told = new Set<number>(), read = new Set<string>(), more = 'and tell them that the paper has to be thick and the colours bright but not before nine'.split(' ')
      desk.through(perhapsIn(lines)[0]!.id, { chance: 1, ready: true }); read.add(perhapsIn(lines)[0]!.id)
      await pass(900)
      for (const [n, word] of more.entries()) {
        adds(pro, word, 3_400 + n * 450)
        for (const { id, n: nth } of asidesIn(lines)) if (!told.has(nth)) { told.add(nth); setTimeout(() => desk.through(id, { aside: { n: nth, isTheirs: true } }), 300) }
        for (const { id } of perhapsIn(lines)) if (!read.has(id)) { read.add(id); setTimeout(() => desk.through(id, { chance: reads }), 500) }
        await pass(450)
      }
      expect([reads, overAt(pro, at)]).toEqual([reads, []])
      for (let i = 0; i < 4; i++) { await pass(300); pro.pro.listened(); for (const { id, n: nth } of asidesIn(lines)) if (!told.has(nth)) { told.add(nth); desk.through(id, { aside: { n: nth, isTheirs: true } }) } }
      desk.through(perhapsIn(lines).at(-1)!.id, { chance: 1 })
      expect(pro.pro.theirs(true)(pro.words!.text)).toBe(pro.words!.text)
    }
  })
  it('and nobody who speaks on near the Pro is cut off by that', async () => {
    const { desk, lines, pro, at } = await asked('Tell Shop to print the menu.')
    desk.through(perhapsIn(lines)[0]!.id, { chance: 1, ready: true })
    await pass(1_200)
    adds(pro, 'and the', 3_600); desk.through(perhapsIn(lines)[0]!.id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs: true } })
    await pass(300); pro.pro.listened(); desk.through(perhapsIn(lines).at(-1)!.id, { chance: 0.02 })
    for (let i = 0; i < 8; i++) { await pass(800); pro.isNear = true; adds(pro, `word${i}`, 5_000 + i * 800); await pass(200); pro.control('pause'); desk.through(perhapsIn(lines).at(-1)!.id, { chance: 0.02 }) }
    expect(overAt(pro, at)).toEqual([])
    expect(pro.pro.theirs(true)(pro.words!.text)).toBe(pro.words!.text)
  })
  it('nor are the others waited for word by word in the middle of something, where Chief tells of none', async () => {
    const { desk, lines, pro, at } = await asked('Tell Shop that the'), read = new Set<string>()
    for (let ms = 0; ms < 40_000 && !overAt(pro, at).length; ms += 1_200) {
      for (const { id } of perhapsIn(lines)) if (!read.has(id)) { read.add(id); desk.through(id, { chance: 0.02 }) }
      await pass(1_200); adds(pro, 'boat', 3_000 + ms)
    }
    expect(overAt(pro, at)[0]).toBeLessThanOrEqual(15_500)
  })
  it('in the middle of something they are waited for no longer where others talk than in a quiet room', async () => {
    const { desk, lines, pro, at } = await asked('Tell Shop that the')
    desk.through(perhapsIn(lines)[0]!.id, { chance: 0.02 })
    for (let ms = 0; ms < 40_000 && !overAt(pro, at).length; ms += 1_000) { pro.control('resume'); await pass(1_000); pro.words = { ...pro.words!, behindMs: 200 + ms, listenedMs: 3_000 + ms }; pro.pro.listened() }
    expect(overAt(pro, at)[0]).toBeLessThanOrEqual(15_500)
  })

  // Two streams hear them, each in one language: where a word stood in the one says nothing of the other (voiceEars.ts).
  it('what is made out in the other language takes the place of all of it, and no word is cut out by where one stood before', async () => {
    const all = deskOf(), { desk, lines } = all, pro = all.plug()
    const says = (text: string, listenedMs: number, isOther: boolean) => { pro.words = { text, behindMs: 200, listenedMs, isFinal: true, unsure: [], isOther }; pro.pro.listened() }
    pro.control('talk')
    pro.talks = 'chief'
    pro.pro.begun()
    says('He plays the old trombone', 1_800, true)
    pro.nearFromMs = 2_200
    says('He plays the old trombone. Get a whole band there', 3_500, true)
    await pass(450)
    pro.control('pause')
    const first = perhapsIn(lines).at(-1)!
    expect(asidesIn(lines).at(-1)).toMatchObject({ id: first.id, isBefore: true })
    // Nor where the end alone is in the other language.
    desk.through(first.id, { aside: { n: asidesIn(lines).at(-1)!.n, isTheirs: false } })
    expect([false, true].map((isOther) => pro.pro.theirs(true)('M\u1ed9t hai ba b\u1ed1n n\u0103m s\u00e1u', isOther))).toEqual(['M\u1ed9t hai ba b\u1ed1n n\u0103m s\u00e1u', 's\u00e1u'])
    // Fewer letters than those, and new all the same.
    says('G\u1eedi b\u1ea3ng gi\u00e1 cho kh\u00e1ch', 3_600, false)
    const second = perhapsIn(lines).at(-1)!
    expect([second.text, second.id === first.id]).toEqual(['G\u1eedi b\u1ea3ng gi\u00e1 cho kh\u00e1ch', false])
    await pass(750)
    desk.through(first.id, { chance: 1, ready: true })
    expect(pro.pro.theirs(true)(pro.words!.text)).toBe('G\u1eedi b\u1ea3ng gi\u00e1 cho kh\u00e1ch')
  })

  // "Cousin plays the trombone. The red boat is painted": a colleague's words stood before theirs, in each turn (2026-12-30).
  const begins = async () => {
    const all = deskOf(), pro = all.plug(), says = (text: string, listenedMs: number) => { pro.words = { text, behindMs: 200, listenedMs, isFinal: true, unsure: [] }; pro.pro.listened() }
    pro.control('talk')
    pro.talks = 'chief'
    pro.pro.begun()
    says('He plays', 900)
    says('He plays the trombone.', 1_800)
    // Then they speak, and it shows how far off that was.
    pro.nearFromMs = 2_200
    says('He plays the trombone. Is the boat', 2_900)
    says('He plays the trombone. Is the boat painted?', 3_500)
    await pass(450)
    pro.control('pause')
    return { ...all, pro }
  }
  it.each([[false, 'Is the boat painted?'], [true, 'He plays the trombone. Is the boat painted?'], [undefined, 'He plays the trombone. Is the boat painted?']])('words from before they had begun are asked about at their pause: theirs %s', async (isTheirs, text) => {
    const { desk, lines, pro } = await begins(), told = perhapsIn(lines).at(-1)!
    expect(told.text).toBe('Is the boat painted?')
    expect(asidesIn(lines)).toEqual([{ id: told.id, n: expect.any(Number), text: 'He plays the trombone.', isBefore: true }])
    if (isTheirs === undefined) await pass(750)
    else desk.through(told.id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs } })
    expect(perhapsIn(lines).at(-1)!.text).toBe(text)
    expect(pro.pro.theirs(true)(pro.words!.text)).toBe(text)
  })
  it('and that ends their turn no later than without them', async () => {
    const { desk, lines, pro } = await begins(), { id } = perhapsIn(lines).at(-1)!, at = performance.now() - 450
    desk.through(id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs: false } })
    desk.through(id, { chance: 1, ready: true })
    await pass(5_000)
    expect(overAt(pro, at)).toEqual([1_950])
  })

  // "Why?" was their whole answer. Its first letters were made out while their voice still rose, and all of it was taken for somebody else's word before
  // theirs: Chief was told of no word, their microphone stayed open for 12 s, and the talk was over (2026-12-31).
  it.each([['Wh', 'Why?'], ['Ye', 'Yes, tell Shop.']])('a word whose first letters came before their voice was at its loudest is theirs: %s, %s', async (first, all) => {
    const { desk, lines, plug } = deskOf(), pro = plug(), says = (text: string, listenedMs: number) => { pro.words = { text, behindMs: 200, listenedMs, isFinal: true, unsure: [] }; pro.pro.listened() }
    pro.control('talk')
    pro.talks = 'chief'
    pro.pro.begun()
    says(first, 700)
    pro.nearFromMs = 800
    says(all.split(' ')[0]!.replace(',', ''), 1_000)
    says(all, 1_400)
    await pass(450)
    const at = performance.now() - 450
    pro.control('pause')
    const told = perhapsIn(lines).at(-1)!
    expect([told.text, asidesIn(lines)]).toEqual([all, []])
    desk.through(told.id, { chance: 1, ready: true })
    await pass(4_000)
    expect(overAt(pro, at)).toEqual([1_950])
    expect(pro.pro.theirs(true)(pro.words!.text)).toBe(all)
  })

  // "You can talk again." in one breath, by one near voice, was "again." to Chief: "You can talk" was told 1.63 s after the microphone had opened, as their voice still was half as loud as at its loudest (2027-01-02).
  const tone_ = (rms: number, ms: number): Buffer => { const pcm = Buffer.alloc(32 * ms); for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(i % 2 ? rms : -rms, i * 2); return pcm }
  /** [first] is said for [ms] as loud as [rms], and [rest] [gap] ms behind it, near; the one is told at 1.63 s, the other 0.3 s after its end. */
  const rises = (first: string, rest: string, { rms = 700, gap = 0, ms = 750, isLoud = false } = {}) => {
    const all = deskOf(), pro = all.plug(), sound = pro.hears = new VoiceLevel(16_000), look = (text: string, listenedMs: number) => { pro.words = { text, behindMs: 200, listenedMs, isFinal: false, unsure: [] }; pro.pro.listened() }
    if (isLoud) all.desk.loud.add(pro.port.mac)
    pro.control('talk'); pro.talks = 'chief'; pro.pro.begun()
    sound.add(tone_(40, 1_480 - ms)); sound.add(tone_(rms, ms)); sound.add(tone_(gap ? 40 : rms, gap ? 150 : 450))
    look(first, 1_630)
    if (gap > 150) sound.add(tone_(40, gap - 150))
    const end = (gap ? Math.max(1_630, 1_480 + gap) : 1_930) + 440
    sound.add(tone_(1_700, 440)); sound.add(tone_(40, 300))
    look(`${first} ${rest}`, end + 300)
    return { ...all, pro, isThere: () => pro.pro.theirs(true)(`${first} ${rest}`), isDoubted: () => pro.pro.doubted()(`${first} ${rest}`) !== undefined }
  }
  const paused = async ({ pro }: ReturnType<typeof rises>): Promise<void> => { await pass(450); pro.control('pause') }
  const SOFT = [['You can talk', 'again.', 0], ['You can talk', 'again.', 300], ['Tell Shop to', 'print the menu.', 0], ['Tell Shop to', 'print the menu.', 600], ['Delete', 'the old photos.', 300]] as const
  it.each(SOFT.flatMap((one) => [true, undefined, false].map((isTheirs) => [...one, isTheirs] as const)))('the soft beginning of what they say in one breath is never cut in silence: "%s %s" %d ms, theirs %s', async (first, rest, gap, isTheirs) => {
    const all = rises(first, rest, { gap }); await paused(all)
    const [aside] = asidesIn(all.lines), whole = `${first} ${rest}`
    // Nothing waits for it, and it is no doubt by itself.
    expect([perhapsIn(all.lines).at(-1)!.text, aside!.text, all.isThere(), all.isDoubted()]).toEqual([whole, first, whole, false])
    if (isTheirs === undefined) await pass(750)
    else all.desk.through(aside!.id, { aside: { n: aside!.n, isTheirs } })
    expect([all.isThere(), all.isDoubted()]).toEqual([whole, isTheirs === false])
  })
  // The recognizer tells where a sentence ends when it likes, or never (2027-01-02).
  it.each([['We should delete the old photos', 'Tell Shop to print the menu.', false], ['We should delete the old photos', 'Tell Shop to print the menu.', true]])('a whole sentence of a colleague in front is never in an order undoubted: "%s" "%s", its end told later: %s', async (first, rest, isLate) => {
    const all = rises(first, rest, { gap: 300 }); await paused(all)
    if (isLate) { all.pro.words = { text: `${first}. ${rest}`, behindMs: 600, listenedMs: 2_900, isFinal: false, unsure: [] }; all.pro.pro.listened() }
    const [aside] = asidesIn(all.lines)
    all.desk.through(aside!.id, { aside: { n: aside!.n, isTheirs: false } })
    expect([all.isThere(), all.isDoubted()]).toEqual([isLate ? rest : `${first} ${rest}`, true])
  })
  it.each([true, false, undefined])('a sentence of its own in front of theirs, in one breath, is asked about: theirs %s', async (isTheirs) => {
    const all = rises('He plays the trombone.', 'Is the boat painted?', { gap: 300 }); await paused(all)
    const [aside] = asidesIn(all.lines)
    expect(aside).toMatchObject({ text: 'He plays the trombone.', isBefore: true })
    if (isTheirs === undefined) await pass(750)
    else all.desk.through(aside!.id, { aside: { n: aside!.n, isTheirs } })
    // With no word from Chief, as left out, it is not in silence: what would be sent is read back.
    expect([all.isThere(), all.isDoubted()]).toEqual(isTheirs === false ? ['Is the boat painted?', true] : ['He plays the trombone. Is the boat painted?', isTheirs === undefined])
  })
  it('one or two words in front say nothing of who says them: they stay, in doubt', async () => {
    const all = rises('Hey Kite.', 'Print the menu.', { gap: 300 }); await paused(all)
    const [aside] = asidesIn(all.lines)
    all.desk.through(aside!.id, { aside: { n: aside!.n, isTheirs: false } })
    expect([all.isThere(), all.isDoubted()]).toEqual(['Hey Kite. Print the menu.', true])
  })
  it.each([['after a pause', { gap: 1_200 }], ['where others are known to speak', { gap: 300, isLoud: true }]])('%s what came before is out once Chief tells that it is another, as before', async (_, how) => {
    const all = rises('You can talk', 'again.', how); await paused(all)
    const [aside] = asidesIn(all.lines)
    all.desk.through(aside!.id, { aside: { n: aside!.n, isTheirs: false } })
    expect([all.isThere(), all.isDoubted()]).toEqual(['again.', false])
  })

  it('and what a colleague had said until a quarter of a second before they spoke is asked about', async () => {
    const { lines, plug } = deskOf(), pro = plug(), says = (text: string, listenedMs: number) => { pro.words = { text, behindMs: 200, listenedMs, isFinal: true, unsure: [] }; pro.pro.listened() }
    pro.control('talk')
    pro.talks = 'chief'
    pro.pro.begun()
    says('He plays the trombone.', 1_800)
    pro.nearFromMs = 2_020
    says('He plays the trombone. Is the boat painted?', 2_900)
    await pass(450)
    pro.control('pause')
    expect([perhapsIn(lines).at(-1)!.text, asidesIn(lines).map(({ text }) => text)]).toEqual(['Is the boat painted?', ['He plays the trombone.']])
  })

  // "Yes, Shop." was "Yes." to Chief, 8 times in a day: the recognizer tells of a word some time after it was said, and near voices were looked for only behind the
  // look before that, which is the pause behind the "Yes." (2026-12-31).
  const tone = (rms: number, ms: number): Buffer => { const pcm = Buffer.alloc(32 * ms); for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(i % 2 ? rms : -rms, i * 2); return pcm }
  /** They say [first], pause for [gap] ms, and then [rest] is heard for [ms] as loud as [rms]; its words are told [late] ms after it. */
  const says = async (first: string, gap: number, rest: string, { rms = 4_000, ms = 400, late = 700, before = 0 } = {}) => {
    const all = deskOf(), pro = all.plug(), from = before + 400, end = from + 350
    pro.control('talk'); pro.talks = 'chief'; pro.pro.begun()
    const sound = pro.hears = new VoiceLevel(16_000), look = (text: string, listenedMs: number) => { pro.words = { text, behindMs: 200, listenedMs, isFinal: false, unsure: [] }; pro.pro.listened() }
    sound.add(tone(before ? 1_600 : 40, before)); sound.add(tone(40, 400)); sound.add(tone(4_000, 350)); sound.add(tone(40, gap))
    look(first, end + 150)
    await pass(200)
    sound.add(tone(rms, ms)); sound.add(tone(40, late))
    for (let at = end + 350; at < end + gap + ms + late - 100; at += 250) look(first, at)
    look(`${first} ${rest}`, end + gap + ms + late)
    return { ...all, pro, isThere: () => pro.pro.theirs(true)(`${first} ${rest}`), isDoubted: () => pro.pro.doubted()(`${first} ${rest}`) !== undefined, look }
  }
  it.each([['Yes.', 'Shop.', 300], ['Yes.', "Read me shop's question.", 1_200], ['No.', 'Docs.', 350], ['Okay.', 'Tell Shop to wait.', 1_000]])('a short word, a pause, and the rest as loud is all theirs: "%s %s"', async (first, rest, ms) => {
    for (const gap of [150, 400, 650, 900]) {
      const { isThere, isDoubted, lines } = await says(first, gap, rest, { ms })
      expect([gap, isThere(), isDoubted(), asidesIn(lines)]).toEqual([gap, `${first} ${rest}`, false, []])
    }
  })
  it.each([['Yes.', 'Shop.', 300], ['Use the small print.', 'but not the price', 900], ['Tell Shop to open.', 'tomorrow', 450], ['Tell Docs it is fine.', 'do not send it yet', 1_000]])('and so is what they say in one breath as their voice drops, but a send is read back where nobody could tell: "%s %s"', async (first, rest, ms) => {
    for (const gap of [0, 200, 500, 650]) {
      const { desk, lines, isThere, isDoubted } = await says(first, gap, rest, { ms, rms: 1_500 })
      desk.through(perhapsIn(lines)[0]!.id, { chance: 1, ready: true })
      expect([gap, isThere(), isDoubted()]).toEqual([gap, `${first} ${rest}`, true])
    }
  })
  it('that it is theirs is sure once Chief says so', async () => {
    const { desk, lines, isThere, isDoubted } = await says('Use the small print.', 300, 'but not the price', { rms: 1_500, ms: 900 })
    desk.through(perhapsIn(lines)[0]!.id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs: true } })
    expect([isThere(), isDoubted()]).toEqual(['Use the small print. but not the price', false])
  })
  it('one or two words tell nobody whose they are: they stay, in doubt, whatever is said of them', async () => {
    const { desk, lines, isThere, isDoubted } = await says('Yes.', 300, 'Shop.', { rms: 1_500 })
    desk.through(perhapsIn(lines)[0]!.id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs: false } })
    expect([isThere(), isDoubted()]).toEqual(['Yes. Shop.', true])
  })
  it('somebody else who cuts in is left out where Chief hears that it is another, and what went without it is read back', async () => {
    const { desk, lines, isThere, isDoubted } = await says('Tell Shop to open.', 300, 'hey Tom, what about lunch?', { rms: 1_500, ms: 1_200 })
    desk.through(perhapsIn(lines)[0]!.id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs: false } })
    expect([isThere(), isDoubted()]).toEqual(['Tell Shop to open.', true])
  })
  /** They say [first], told [early] ms before its end, and [gap] ms later somebody [as] loud says [rest], word by word, 300 ms each and told 250 ms behind. Chief answers each aside with [isTheirs] [after] so many ms, or never. */
  const follows = async (first: string, gap: number, rest: string, { early = -150, as = 1_200, isTheirs = false as boolean | null, isLoud = false, after = 200, isPause = true, still = 700 } = {}) => {
    const all = deskOf(), { desk, lines } = all, pro = all.plug()
    if (isLoud) desk.loud.add(pro.port.mac)
    pro.control('talk'); pro.talks = 'chief'; pro.pro.begun()
    const sound = pro.hears = new VoiceLevel(16_000), words = rest.split(' '), end = 1_400, told = new Set<number>(), read = new Set<string>()
    const loudAt = (at: number) => at >= 400 && at < end ? 4_000 : at >= end + gap && at < end + gap + words.length * 300 && (at - end - gap) % 300 < 240 ? as : 40
    const stop = end + gap + words.length * 300 + still
    let from = 0, text = ''
    for (let at = 100; at <= stop; at += 100) {
      for (; from < at; from += 20) sound.add(tone(loudAt(from), 20))
      await pass(100)
      if (isPause && at === end + 500) pro.control('pause')
      const known = words.filter((_, n) => at >= end + gap + (n + 1) * 300 + 250)
      text = at >= end - early ? [first, ...known].join(' ') : ''
      if (text) { pro.words = { text, behindMs: 0, listenedMs: at, isFinal: false, unsure: [] }; pro.pro.listened() }
      // It was all, as their model has it.
      for (const { id } of perhapsIn(lines)) if (!read.has(id)) { read.add(id); desk.through(id, { chance: 1, ready: true }) }
      for (const { id, n } of asidesIn(lines)) if (!told.has(n)) { told.add(n); if (isTheirs !== null) setTimeout(() => desk.through(id, { aside: { n, isTheirs } }), after) }
    }
    const theirs = pro.pro.theirs(true)(text), isDoubted = pro.pro.doubted()(theirs) !== undefined
    return { theirs, isDoubted, logged: pro.logged.filter((line) => line.startsWith('chief: words behind')) }
  }
  it('a colleague who talks on right behind them is left out, though each word of theirs is told and asked about by itself', async () => {
    for (const gap of [200, 500]) expect([gap, await follows('Tell Shop to open.', gap, 'hey Tom what about lunch we could go')]).toEqual([gap, { theirs: 'Tell Shop to open.', isDoubted: expect.any(Boolean), logged: [expect.stringMatching(/kept=0 out=[1-8] /)] }])
  })
  it('and in a room where others are known to speak that is no doubt, whether Chief had told or not', async () => {
    for (const isTheirs of [false, null]) for (const rest of ['lunch', 'hey Tom what about lunch']) expect(await follows('Tell Shop to open.', 300, rest, { isLoud: true, isTheirs })).toMatchObject({ theirs: 'Tell Shop to open.', isDoubted: false })
  })
  it('nor does it go with theirs unread where Chief tells only after it was waited for, or where the Pro hears no pause', async () => {
    for (const [after, isTheirs, isPause] of [[750, false, true], [1_200, false, true], [200, null, false], [200, null, true]] as const) for (const gap of [200, 400]) for (const still of [700, 1_500, 2_500, 3_500]) {
      const { theirs, isDoubted } = await follows('Tell Shop to open.', gap, 'hey Tom what about lunch', { after, isTheirs, isPause, still })
      expect([after, isTheirs, isPause, gap, still, theirs === 'Tell Shop to open.' || isDoubted]).toEqual([after, isTheirs, isPause, gap, still, true])
    }
  })
  it('a hum behind them is nothing', async () => {
    for (const hum of ['Mm', 'uh huh', 'Hmm.']) expect([hum, await follows('Yes.', 300, hum)]).toMatchObject([hum, { theirs: 'Yes.', isDoubted: false }])
  })
  it('nor is the end of their own word, told while it sounds, a near voice behind it', async () => {
    for (const early of [100, 200]) for (const gap of [300, 900, 1_200]) {
      const { theirs, isDoubted } = await follows('Tell Shop to open.', gap, 'hey', { early })
      expect([early, gap, theirs === 'Tell Shop to open.' || isDoubted]).toEqual([early, gap, true])
    }
  })
  it('one who comes after a while is left out as before, and in doubt only where nobody could tell', async () => {
    for (const isKnown of [true, false]) {
      const { desk, lines, isThere, isDoubted } = await says('Tell Shop to open.', 1_100, 'hey Tom, what about lunch?', { rms: 1_500, ms: 1_200 }), { id } = perhapsIn(lines)[0]!
      desk.through(id, { chance: 1, ready: true })
      if (isKnown) desk.through(id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs: false } })
      expect([isKnown, isThere(), isDoubted()]).toEqual([isKnown, 'Tell Shop to open.', !isKnown])
    }
  })
  it('how many words were left out or are in doubt is told once, with why, and none of them', async () => {
    const { pro, isThere } = await says('Yes.', 300, 'Shop.', { rms: 1_500 })
    isThere()
    const told = pro.logged.filter((line) => line.startsWith('chief: words behind theirs'))
    expect(told).toEqual(['chief: words behind theirs · kept=1 out=0 · nobody told, one breath'])
  })

  // The recognizer tells a second of words at once: the first of somebody farther off came with their last, and were all theirs (2027-01-02).
  /** They say [first] near the Pro, [gap] ms later [rest] is heard as loud as [as], and both are told in one look. The pause comes 450 ms behind theirs. */
  const atOnce = async (first: string, gap: number, rest: string, { as = 1_200, ms = 900 } = {}) => {
    const all = deskOf(), pro = all.plug(), sound = pro.hears = new VoiceLevel(16_000), text = `${first} ${rest}`.trim(), listenedMs = 400 + 900 + gap + ms
    pro.control('talk'); pro.talks = 'chief'; pro.pro.begun()
    for (const [rms, long] of [[40, 400], [4_000, 900], [40, gap], [as, ms], [40, 500]] as const) sound.add(tone(rms, long))
    const look = (more = 0) => { pro.words = { text, behindMs: 200 + more, listenedMs: listenedMs + more, isFinal: false, unsure: [] }; pro.pro.listened() }
    look()
    await pass(300)
    pro.control('pause')
    look(300)
    return { ...all, pro, look, isThere: () => pro.pro.theirs(true)(text), isDoubted: () => pro.pro.doubted()(text) !== undefined }
  }
  it('what somebody farther off says after a pause, told in one look with the end of theirs, is none of theirs', async () => {
    const { lines, isThere } = await atOnce('Is the boat painted?', 900, 'we can meet at three')
    expect([perhapsIn(lines)[0]!.text, asidesIn(lines).map(({ text }) => text), isThere()]).toEqual(['Is the boat painted?', ['we can meet at three'], 'Is the boat painted?'])
  })
  it.each([[null, 'Is the boat painted? we can meet at three', false], [true, 'Is the boat painted? we can meet at three', false], [false, 'Is the boat painted?', true]])('in one breath it stays until Chief hears another in it, and nothing waits for that: told %s', async (isTheirs, all, isDoubt) => {
    const { desk, lines, pro, isThere, isDoubted } = await atOnce('Is the boat painted?', 200, 'we can meet at three'), { id, text } = perhapsIn(lines)[0]!
    expect([text, asidesIn(lines).map(({ text }) => text), isDoubted()]).toEqual(['Is the boat painted? we can meet at three', ['we can meet at three'], false])
    desk.through(id, { chance: 1, ready: true })
    const before = pro.told.length
    if (isTheirs !== null) desk.through(id, { aside: { n: asidesIn(lines)[0]!.n, isTheirs } })
    expect([isThere(), isDoubted(), perhapsIn(lines).at(-1)!.text, perhapsIn(lines).length]).toEqual([all, isDoubt, all, isTheirs === false ? 2 : 1])
    // Theirs begins no silence anew.
    expect(pro.told.slice(before).map(([, what]) => what)).not.toContain('word')
  })
  it('nor does it hold the microphone open', async () => {
    const over = async (as: number) => { const { desk, lines, pro } = await atOnce('Is the boat painted?', 200, 'we can meet at three', { as }), at = performance.now(); desk.through(perhapsIn(lines)[0]!.id, { chance: 1, ready: true }); await pass(4_000); return Math.round(pro.told.find(([, what]) => what === 'over')![0] - at) }
    expect(await over(1_200)).toBe(await over(4_000))
  })
  it('one or two words in one breath are not asked about, nor is the end of one sentence, however their voice drops', async () => {
    expect(asidesIn((await atOnce('Is the boat painted', 50, 'at three?', { ms: 400 })).lines)).toEqual([])
    for (const as of [60, 1_200]) {
      const { lines, isThere } = await atOnce('Is the boat', 0, 'painted as we said?', { as })
      expect([as, asidesIn(lines), isThere()]).toEqual([as, [], 'Is the boat painted as we said?'])
    }
  })

  it('their own word before the pause that is made out late is none of it', async () => {
    const { lines, pro } = await asked('Is the page')
    pro.isNear = true
    adds(pro, 'ready?', 2_600)
    expect([asidesIn(lines), perhapsIn(lines).at(-1)!.text]).toEqual([[], 'Is the page ready?'])
  })
})

// They asked an agent something, a colleague talked on at the next desk, and no answer was heard on the open line (2026-12-31).
describe('a recording in which nobody comes near', () => {
  const behind = async () => {
    const all = deskOf(), pro = all.plug(), says = (text: string, listenedMs: number, loud: number) => { pro.loud = loud; pro.words = { text, behindMs: 200, listenedMs, isFinal: false, unsure: [] }; pro.pro.listened() }
    pro.control('talk')
    pro.talks = 'chief'
    pro.pro.begun()
    says('Is the boat painted?', 1_500, -20)
    pro.pro.recorded(true)
    pro.talks = undefined
    pro.pro.heard('Is the boat painted?', 100)
    all.desk.end(true, all.lines.flatMap((line) => 'heard' in line ? [line.heard.id] : []).at(-1))
    pro.talks = 'chief'
    pro.pro.begun()
    pro.told.length = 0
    const perhaps = () => all.lines.flatMap((line) => 'perhaps' in line ? [line.perhaps] : []).at(-1)
    return { ...all, pro, says, perhaps }
  }
  it('is the room\'s: the Pro is told of no word, and it is not held open', async () => {
    const { desk, pro, says, perhaps } = await behind()
    says('He plays the trombone', 900, -33)
    says('He plays the trombone every night.', 1_800, -33)
    expect(perhaps()).toMatchObject({ text: 'He plays the trombone every night.', late: true })
    desk.through(perhaps()!.id, { room: true })
    await pass(3_000)
    expect(pro.told.map(([, what]) => what)).toEqual(['over'])
  })
  it('or theirs in a low voice, where Chief does not say otherwise: the Pro hears of it, and they are waited for', async () => {
    const { pro, says, perhaps } = await behind()
    says('And the oars.', 900, -33)
    expect([pro.told, perhaps()!.text]).toEqual([[], 'And the oars.'])
    await pass(750)
    expect(pro.told[0]![1]).toBe('word')
  })
  it('and as they speak up themselves it is as ever', async () => {
    const { pro, says } = await behind()
    says('He plays the trombone', 900, -33)
    says('He plays the trombone Paint the oars', 1_900, -20)
    expect(pro.told.map(([, what]) => what)).toEqual(['word'])
  })
})

describe('a talk whose time is over', () => {
  it.each([[true, 1], [false, 0]])('a voice as near as theirs holds it: whose it is is asked at its first pause, and the room\'s ends it there (%s)', async (isRooms, overs) => {
    const { desk, lines, pro } = (() => { const all = deskOf(), pro = all.plug(); pro.control('talk'); pro.talks = 'chief'; pro.pro.begun(); return { ...all, pro } })()
    const says = (text: string) => { pro.words = { text, behindMs: 0, listenedMs: performance.now(), isFinal: false, unsure: [] }; pro.pro.listened() }
    await pass(19_000)
    says('Did you see the game')
    pro.control('pause')
    const perhaps = () => lines.flatMap((line) => 'perhaps' in line ? [line.perhaps] : []).at(-1)!
    expect(perhaps()).not.toHaveProperty('late')
    pro.control('resume')
    await pass(1_100)
    says('Did you see the game last night.')
    expect(perhaps()).toMatchObject({ text: 'Did you see the game last night.', late: true })
    pro.told.length = 0
    if (isRooms) desk.through(perhaps().id, { room: true })
    expect(pro.told.filter(([, what]) => what === 'over')).toHaveLength(overs)
  })
})

describe('a room that is never quiet', () => {
  let from = 0
  /** What was made out once so much of the sound was listened to: told about once a second, whether there is a new word or not, a quarter of a second behind it. */
  const known = async (pro: FakePro, text: string, seconds: number, isFinal = false) => {
    await pass(Math.max(0, from + seconds * 1_000 + 250 - performance.now()))
    pro.words = { text, behindMs: 250, listenedMs: seconds * 1_000, isFinal, unsure: [] }
    pro.pro.listened()
  }
  /** Chief's model takes them to be through with what it was told of last. */
  const isThrough = (desk: ChiefDesk, lines: ChiefLine[], chance = 1) => {
    const { perhaps } = lines.findLast((line) => 'perhaps' in line) as { perhaps: { id: string } }
    desk.through(perhaps.id, { chance, ready: true, plain: true })
  }
  const opens = (pro: FakePro) => {
    pro.talks = 'chief'
    pro.pro.begun()
    from = performance.now()
  }
  const guesses = (lines: ChiefLine[]) => lines.flatMap((line) => 'perhaps' in line ? [line.perhaps.text] : [])
  const begun = () => {
    const all = deskOf(), pro = all.plug()
    pro.control('talk')
    opens(pro)
    return { ...all, pro }
  }
  /** That sentence is over on the Pro, and Chief has answered it. */
  const answered = async (pro: FakePro, desk: ChiefDesk, lines: ChiefLine[], text: string) => {
    pro.thinking = true
    pro.pro.recorded(true)
    pro.talks = undefined
    pro.pro.heard(text, 300, pro.pro.ended())
    const { heard } = lines.findLast((line) => 'heard' in line) as { heard: { id: string } }
    desk.say(clip({ id: 5, answers: heard.id }))
    await pass(100)
    opens(pro)
    pro.frames.length = lines.length = 0
  }

  it('ends what they say a second after its last word, where they are through', async () => {
    const { desk, lines, pro } = begun()
    await known(pro, 'Sure.', 2.1)
    await known(pro, 'Sure. What is', 3.1)
    await known(pro, 'Sure. What is the issue?', 4.1)
    expect(pro.sentOf('chief.heard')).toEqual([{ t: 'chief.heard' }, { t: 'chief.heard' }, { t: 'chief.heard' }])
    await known(pro, 'Sure. What is the issue?', 4.6)
    expect([pro.sentOf('chief.heard').length, guesses(lines)]).toEqual([3, []])
    await known(pro, 'Sure. What is the issue?', 5.1)
    expect(guesses(lines)).toEqual(['Sure. What is the issue?'])
    expect(pro.sentOf('chief.heard').some(({ over }) => over)).toBe(false)
    isThrough(desk, lines)
    expect(pro.sentOf('chief.heard').at(-1)).toEqual({ t: 'chief.heard', over: true })
    // Said once, as a Pro from before it goes on recording.
    await known(pro, 'Sure. What is the issue?', 6.1)
    expect(pro.told.filter(([, what]) => what === 'over')).toHaveLength(1)
  })

  it.each([[0.5, 1_250], [0, 6_500]])('through by %s: %s ms after that word, and held open until then, as a Pro shuts it after four seconds without one', async (chance, ms) => {
    const { desk, lines, pro } = begun()
    await known(pro, 'Tell docs to', 2)
    const [[word]] = pro.told as [[number, string]]
    await known(pro, 'Tell docs to', 3)
    isThrough(desk, lines, chance)
    await known(pro, 'Tell docs to', 4)
    await known(pro, 'Tell docs to', 5)
    for (const second of [6, 7, 8, 9]) await known(pro, 'Tell docs to', second)
    // As the sound had it, which the recognizer was a quarter of a second behind: it may still have been said as it was told.
    const told = pro.told.map(([at, what]) => [at - word + 250, what])
    expect(told.at(-1)).toEqual([ms, 'over'])
    expect(told.slice(1, -1).map(([, what]) => what)).toEqual(told.slice(1, -1).map(() => 'hold'))
    told.slice(1).forEach(([ms], i) => expect((ms as number) - (told[i]![0] as number)).toBeLessThan(2_300))
  })

  it('a reading that was asked for only then has the time it takes, and one that never comes no more than that', async () => {
    const { lines, pro } = begun()
    await known(pro, 'Tell docs to', 2)
    // The next look came late: they would be over by now, with nobody knowing whether they were through.
    await known(pro, 'Tell docs to', 4.4)
    expect(guesses(lines)).toEqual(['Tell docs to'])
    await pass(600)
    expect(pro.told.at(-1)![1]).toBe('hold')
    await pass(200)
    expect(pro.told.at(-1)![1]).toBe('over')
  })

  it('Chief is told as soon as the recognizer has closed what they said, whole or not, where it is known that no pause will tell', async () => {
    const { desk, lines, pro } = begun()
    await known(pro, 'What waits?', 2)
    await known(pro, 'What waits?', 3)
    isThrough(desk, lines)
    await answered(pro, desk, lines, 'What waits?')
    await known(pro, 'Tell docs', 1)
    expect(guesses(lines)).toEqual([])
    await known(pro, 'Tell docs to', 1.5, true)
    expect(guesses(lines)).toEqual(['Tell docs to'])
  })

  it('and none of its words is sure then: no ear says that they are silent', async () => {
    const { desk, lines, pro } = begun()
    await known(pro, 'Yes.', 2, true)
    await known(pro, 'Yes.', 3, true)
    expect(guesses(lines)).toEqual(['Yes.'])
    isThrough(desk, lines)
    pro.thinking = true
    pro.pro.recorded(true)
    expect(pro.pro.ended()).toBeUndefined()
    pro.pro.heard('Yes. But not Europe.', 300)
    expect(lines.flatMap((line) => 'heard' in line ? [line.heard.text] : [])).toEqual(['Yes. But not Europe.'])
  })

  it('a second later when their voice is in it again by then: a word may be on its way', async () => {
    const { desk, lines, pro } = begun(), told = () => pro.told.map(([, what]) => what).filter((what) => what !== 'hold')
    await known(pro, 'Sure.', 2)
    pro.isLoud = true
    // Chief thinks of it meanwhile, as at a pause in a quiet room, and nothing ends by that: it asked only then, and they waited for both, one after the other (2026-12-31).
    await known(pro, 'Sure.', 3)
    expect([told(), guesses(lines)]).toEqual([['word'], ['Sure.']])
    isThrough(desk, lines)
    expect(told()).toEqual(['word'])
    await known(pro, 'Sure. What is the issue?', 4)
    await known(pro, 'Sure. What is the issue?', 5)
    expect([told(), guesses(lines)]).toEqual([['word', 'word'], ['Sure.', 'Sure. What is the issue?']])
    isThrough(desk, lines)
    expect(told()).toEqual(['word', 'word'])
    // Two of them without a word, and it was the room.
    await known(pro, 'Sure. What is the issue?', 6)
    expect(told()).toEqual(['word', 'word', 'over'])
  })

  it('so it is where they were waited for longer: they go on in the last moment, and are not cut off in their first word', async () => {
    const { desk, lines, pro } = begun()
    await known(pro, 'Tell docs to', 2)
    await known(pro, 'Tell docs to', 3)
    isThrough(desk, lines, 0)
    await known(pro, 'Tell docs to', 4)
    await known(pro, 'Tell docs to', 5)
    pro.isLoud = true
    await known(pro, 'Tell docs to', 6)
    expect(pro.told.some(([, what]) => what === 'over')).toBe(false)
    await known(pro, 'Tell docs to use title 7.', 6.6)
    expect(pro.told.at(-1)![1]).toBe('word')
    // And where that was the room, it is over all the same.
    pro.isLoud = false
    await known(pro, 'Tell docs to use title 7.', 7.6)
    isThrough(desk, lines, 0)
    pro.isLoud = true
    for (const second of [8.6, 9.6, 10.6, 11.6, 12.6, 13.6, 14.6, 15.6]) await known(pro, 'Tell docs to use title 7.', second)
    expect(pro.told.at(-1)![1]).toBe('over')
  })

  it('and not while they go on, however long and with what breaths, nor before their first word', async () => {
    const { lines, pro } = begun()
    await known(pro, '', 3)
    await known(pro, '', 9)
    let text = ''
    for (let second = 10; second < 40; second++) await known(pro, text += ' word', second)
    expect(pro.sentOf('chief.heard')).toEqual(Array.from({ length: 30 }, () => ({ t: 'chief.heard' })))
    expect(guesses(lines)).toEqual([])
  })

  it('one that goes on after all is told as that, and is over a second after its new last word', async () => {
    const { desk, lines, pro } = begun()
    await known(pro, 'Take the lower one', 2)
    await known(pro, 'Take the lower one', 3)
    isThrough(desk, lines)
    lines.length = 0
    await known(pro, 'Take the lower one but not today', 4)
    expect(lines).toEqual([{ speaking: true }])
    await known(pro, 'Take the lower one but not today', 5)
    expect(guesses(lines)).toEqual(['Take the lower one but not today'])
    isThrough(desk, lines)
    expect(pro.told.map(([, what]) => what).filter((what) => what !== 'hold')).toEqual(['word', 'over', 'word', 'over'])
  })

  it('others fall silent there for a moment, and that is no pause of theirs: their last word is what counts', async () => {
    const { desk, lines, pro } = begun()
    await known(pro, 'What waits?', 2)
    await known(pro, 'What waits?', 3)
    isThrough(desk, lines)
    await answered(pro, desk, lines, 'What waits?')
    pro.told.length = 0
    await known(pro, 'Take the lower one.', 2)
    isThrough(desk, lines)
    await pass(600)
    pro.control('pause')
    await pass(200)
    pro.control('resume')
    await known(pro, 'Take the lower one.', 3)
    expect(pro.told.at(-1)![1]).toBe('over')
  })

  it('Chief thinks ahead of the next one as soon as it reads as a whole sentence, and anew when there is more of it', async () => {
    const { desk, lines, pro } = begun()
    await known(pro, 'What waits?', 2)
    await known(pro, 'What waits?', 3)
    isThrough(desk, lines)
    await answered(pro, desk, lines, 'What waits?')
    await known(pro, 'Take the', 2)
    expect(guesses(lines)).toEqual([])
    await known(pro, 'Take the lower one.', 3)
    expect(guesses(lines)).toEqual(['Take the lower one.'])
    await known(pro, 'Take the lower one. And tell them today.', 4)
    expect(guesses(lines)).toEqual(['Take the lower one.', 'Take the lower one. And tell them today.'])
    // It is known that they were through before the first second without a word is over, so nothing is lost by the asking.
    isThrough(desk, lines)
    expect(pro.told.at(-1)![1]).toBe('word')
    await known(pro, 'Take the lower one. And tell them today.', 5)
    expect(pro.told.at(-1)![1]).toBe('over')
    // Once the last of them is over, it is what they said.
    const { perhaps } = lines.findLast((line) => 'perhaps' in line) as { perhaps: { id: string } }
    pro.thinking = true
    pro.pro.recorded(true)
    pro.talks = undefined
    pro.pro.heard('Take the lower one. And tell them today.', 300, pro.pro.ended())
    expect(desk.say(clip({ id: 6, answers: perhaps.id }))).toBe(true)
    await pass(100)
    expect(said(lines)).toEqual([{ said: { id: 6, ok: true } }])
  })

  it('but in a quiet one by the pauses that the Pro hears, as ever; which of the two it is outlives its cable', async () => {
    const { desk, lines, plug, pro } = begun()
    await known(pro, 'What waits?', 2)
    await known(pro, 'What waits?', 3)
    isThrough(desk, lines)
    pro.pro.close()
    const back = plug()
    back.control('talk')
    opens(back)
    lines.length = 0
    await known(back, 'Take the lower one.', 3)
    expect(guesses(lines)).toEqual(['Take the lower one.'])
    // A pause now and then, and the next voice: as loud as before.
    back.control('pause')
    back.control('resume')
    await known(back, 'Take the lower one. Today.', 4)
    expect(guesses(lines)).toEqual(['Take the lower one.', 'Take the lower one. Today.'])
    // A whole recording that a pause ended.
    await answered(back, desk, lines, 'Take the lower one. Today.')
    await known(back, 'And tell them.', 3)
    expect(guesses(lines)).toEqual([])
  })
})

// "The new version is on. And two things need you" was taken as they plugged the Pro in, no byte of it was heard, and it was never said again.
describe('what Chief begins a talk with counts as said', () => {
  const slow = async (): Promise<VoiceAccess> => ({ async *speak() { await new Promise((resolve) => setTimeout(resolve, 300)); yield soundOf(1) } })
  const begin = (over: Parameters<typeof deskOf>[0] = { voice: vi.fn(slow) }) => {
    const all = deskOf(over), pro = all.plug(), told: boolean[] = []
    const taken = all.desk.begin(clip())
    void Promise.resolve(taken).then((is) => told.push(is))
    return { ...all, pro, taken, told }
  }

  it('once it sounds', async () => {
    const { told } = begin()
    await pass(290)
    expect(told).toEqual([])
    await pass(50)
    expect(told).toEqual([true])
  })

  it.each<[string, (made: ReturnType<typeof begin>) => void, Parameters<typeof deskOf>[0]?]>([
    ['the voice fails', () => {}, { voice: vi.fn(async (): Promise<VoiceAccess> => ({ async *speak() { throw new Error('refused') } })) }],
    ['the cable goes before', ({ pro }) => pro.pro.close()],
    ['they tap before', ({ pro }) => pro.control('talk')],
  ])('and not where %s', async (_what, act, over) => {
    const made = begin(over)
    act(made)
    await pass(3_000)
    expect(made.told).toEqual([false])
  })

  it('in a talk that is on, or as an answer, it is taken at once as before, and never where no Pro takes it', async () => {
    const { desk, lines, plug } = deskOf({ voice: vi.fn(slow) }), pro = plug()
    pro.pro.begun()
    pro.thinking = true
    pro.pro.recorded(true)
    pro.pro.heard('What waits?', 300)
    const { heard } = lines.find((line) => 'heard' in line) as { heard: { id: string } }
    expect(desk.begin(clip({ answers: heard.id }))).toBe(true)
    await pass(1_000)
    expect(desk.begin(clip({ id: 8 }))).toBe(true)
    pro.pro.close()
    expect(desk.begin(clip({ id: 9 }))).toBe(false)
  })
})

// A computer that had no time for the port for three seconds, or a cable that stood still: their answer was given up, and they heard nothing.
describe('no word of the Pro on the first of a clip', () => {
  const asked = () => {
    const all = deskOf(), pro = all.plug()
    pro.pro.begun()
    pro.thinking = true
    pro.pro.recorded(true)
    pro.pro.heard('What waits?', 300)
    return { ...all, pro, answers: (all.lines.find((line) => 'heard' in line) as { heard: { id: string } }).heard.id }
  }
  it('an answer waits for it, as they do', async () => {
    const { desk, lines, pro, answers } = asked()
    pro.lostFrames = Infinity
    expect(desk.say(clip({ answers }))).toBe(true)
    await pass(6_000)
    expect(said(lines)).toEqual([])
    pro.lostFrames = 0
    await pass(1_100)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
  })
  it('but not for ever, and what Chief begins of its own is given up after two seconds', async () => {
    const { desk, lines, pro, answers } = asked()
    pro.lostFrames = Infinity
    desk.say(clip({ answers }))
    await pass(16_000)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: false } }])
    const other = deskOf(), its = other.plug()
    its.lostFrames = Infinity
    other.desk.say(clip())
    await pass(2_500)
    expect(said(other.lines)).toEqual([{ said: { id: 7, ok: false } }])
  })
  it('is looked for once more before it is given up: in a process that stood still the clocks come before the port', async () => {
    const { desk, lines, plug } = deskOf(), pro = plug()
    pro.lostAcks = Infinity
    desk.say(clip())
    setTimeout(() => setImmediate(() => { pro.lostAcks = 0; pro.say({ t: 'chief.ack', id: 7, offset: 4_096 }) }), 2_000)
    await pass(3_000)
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
  })
})

// Somebody said one word, it was made out a second or two later, and by then an office was in the microphone again.
describe('an answer to a word that was made out late', () => {
  /** The microphone opened before "Hello?" was made out, and the next recording is under way. */
  const late = () => {
    const all = deskOf()
    const pro = all.plug()
    pro.control('talk')
    pro.pro.begun()
    pro.thinking = true
    pro.pro.recorded(true)
    pro.pro.listensOn()
    pro.pro.begun()
    pro.pro.heard('Hello?', 1_200, undefined, [], true)
    const answers = all.lines.flatMap((line) => 'heard' in line ? [line.heard.id] : [])[0]
    pro.frames.length = all.lines.length = 0
    return { ...all, pro, answers }
  }
  /** That recording ends, and the light thinks about it. */
  const ends = (pro: FakePro) => { pro.talks = undefined; pro.thinking = true; pro.pro.recorded(true) }
  const offers = (pro: FakePro) => pro.sentOf('chief.say').map(({ answer }) => answer)
  const said = (lines: ChiefLine[]) => lines.filter((line) => 'said' in line)

  it('waits for the end of what the Pro hears meanwhile, and until that is known to be nothing', async () => {
    const { desk, lines, pro, answers } = late()
    pro.talks = 'chief'
    expect(desk.say(clip({ id: 5, answers }))).toBe(true)
    await pass(2_000)
    ends(pro)
    await pass(500)
    expect([offers(pro), said(lines)]).toEqual([[false], []])
    pro.pro.heard('', 500)
    await pass(100)
    // Chief goes on, and the light is not told to listen.
    expect([offers(pro), said(lines), pro.sentOf('chief.end')]).toEqual([[false, true], [{ said: { id: 5, ok: true } }], []])
  })

  it('is said to the light that thinks about such a recording once no word of it has shown, and the microphone does not open over it', async () => {
    const { desk, lines, pro, answers } = late()
    ends(pro)
    expect(pro.pro.mayOpen).toBe(true)
    expect(desk.say(clip({ id: 5, answers }))).toBe(true)
    await pass(100)
    expect([offers(pro), pro.pro.mayOpen]).toEqual([[], false])
    pro.pro.unheard()
    await pass(100)
    expect([offers(pro), said(lines)]).toEqual([[true], [{ said: { id: 5, ok: true } }]])
  })

  // The Pro took "One moment." for the answer to the sentence after it, which was made out by then: it held half a clip for 25 seconds and
  // took nothing else.
  it.each([
    ['as they still spoke', (pro: FakePro) => { pro.talks = 'chief' }],
    ['as that was over', (pro: FakePro) => { ends(pro) }],
  ])('never goes as the answer to what they said after it, which is still being made out: it came %s', async (_name, was) => {
    const { desk, lines, pro, answers } = late()
    was(pro)
    expect(desk.say(clip({ id: 5, answers, more: true }))).toBe(true)
    if (pro.talks) ends(pro)
    await pass(700)
    pro.pro.heard('And the label?', 700)
    await pass(100)
    expect(pro.sentOf('chief.say').filter(({ answer }) => answer)).toEqual([])
    expect(said(lines)).toEqual([{ said: { id: 5, ok: false } }])
    // The answer to both is taken.
    const next = lines.flatMap((line) => 'heard' in line ? [line.heard.id] : []).at(-1)
    expect(desk.say(clip({ id: 6, answers: next }))).toBe(true)
    await pass(100)
    expect(said(lines).at(-1)).toEqual({ said: { id: 6, ok: true } })
  })

  it('ends with what was made of it where a word is found after all, and the Pro is not left with half of it', async () => {
    const { desk, lines, pro, answers } = late()
    ends(pro)
    expect(desk.say(clip({ id: 5, answers, more: true }))).toBe(true)
    pro.pro.unheard()
    await pass(100)
    expect(pro.spoken).toBeUndefined()
    pro.pro.heard('And the label?', 1_900)
    await pass(100)
    expect([pro.spoken?.length, said(lines)]).toEqual([32_000, [{ said: { id: 5, ok: false } }]])
    const next = lines.flatMap((line) => 'heard' in line ? [line.heard.id] : []).at(-1)
    expect(desk.say(clip({ id: 6, answers: next }))).toBe(true)
    await pass(100)
    expect(said(lines).at(-1)).toEqual({ said: { id: 6, ok: true } })
  })

  // "Are the pictures in?", "How many orders came in?": they heard the first answer, and then nothing.
  it('the words after it are answered too, though the microphone is open again by the time they are known', async () => {
    const { desk, lines, pro, answers } = late()
    ends(pro)
    expect(desk.say(clip({ id: 5, answers }))).toBe(true)
    pro.pro.unheard()
    await pass(100)
    expect(said(lines)).toEqual([{ said: { id: 5, ok: true } }])
    pro.pro.begun()
    pro.talks = 'chief'
    pro.unheard = true
    pro.pro.heard('And the label?', 700)
    const next = lines.flatMap((line) => 'heard' in line ? [line.heard.id] : []).at(-1)
    expect(desk.say(clip({ id: 6, answers: next }))).toBe(true)
    await pass(100)
    expect(said(lines).at(-1)).toEqual({ said: { id: 6, ok: true } })
    // Once they say more, that is what is answered.
    pro.pro.begun()
    pro.pro.heard('And the shelf?', 700)
    pro.words = { text: 'Stop', behindMs: 100, listenedMs: 0, isFinal: false, unsure: [] }
    pro.pro.listened()
    expect(desk.say(clip({ id: 7, answers: lines.flatMap((line) => 'heard' in line ? [line.heard.id] : []).at(-1) }))).toBe(false)
  })

  // "Hmm.", made out after the question that followed it: the end for the hum was taken for the question's, and its answer for nothing's.
  it('and the end of one says nothing of the other, where it says which it ends', async () => {
    const { desk, lines, pro } = late()
    ends(pro)
    pro.pro.heard('Which one is the oak?', 300)
    const asked = lines.flatMap((line) => 'heard' in line ? [line.heard.id] : []).at(-1)!
    pro.pro.heard('Hmm.', 1_900, undefined, [], true)
    const hum = lines.flatMap((line) => 'heard' in line ? [line.heard.id] : []).at(-1)!
    desk.end(false, hum)
    expect(pro.sentOf('chief.end')).toEqual([])
    expect(desk.say(clip({ id: 5, answers: asked }))).toBe(true)
    await pass(100)
    expect(said(lines)).toEqual([{ said: { id: 5, ok: true } }])
  })

  it('and the light stops thinking at the end of its own', () => {
    const { desk, lines, pro } = late()
    ends(pro)
    pro.pro.heard('Which one is the oak?', 300)
    desk.end(true, lines.flatMap((line) => 'heard' in line ? [line.heard.id] : []).at(-1)!)
    expect(pro.sentOf('chief.end')).toEqual([{ t: 'chief.end', renews: true }])
  })

  it('is said where that recording is taken back', async () => {
    const { desk, lines, pro, answers } = late()
    pro.talks = 'chief'
    expect(desk.say(clip({ id: 5, answers }))).toBe(true)
    await pass(100)
    pro.talks = undefined
    pro.pro.dropped()
    await pass(100)
    expect(said(lines)).toEqual([{ said: { id: 5, ok: true } }])
  })

  it.each([['they said more', 'Are you there?', false], ['what showed was no word', '', true]] as const)('where a word of it shows it waits for that: %s', async (_name, text, isSaid) => {
    const { desk, lines, pro, answers } = late()
    pro.talks = 'chief'
    expect(desk.say(clip({ id: 5, answers }))).toBe(true)
    await pass(500)
    pro.words = { text: 'Are', behindMs: 100, listenedMs: 0, isFinal: false, unsure: [] }
    pro.pro.listened()
    ends(pro)
    await pass(100)
    expect([offers(pro), said(lines)]).toEqual([[false], []])
    pro.pro.heard(text, 300)
    await pass(100)
    expect(said(lines)).toEqual([{ said: { id: 5, ok: isSaid } }])
  })
})

// With voices around, the Pro hears one within a second of the tap, so it never says that nobody spoke, and what waits was never
// brought: the light listened for 20 seconds and went out.
describe('a tap in an office', () => {
  /** They tapped the light, and the first recording is over with a voice in it and no word. */
  const tapped = (waits = 2) => {
    const all = deskOf()
    all.desk.list(rows(waits))
    const pro = all.plug()
    pro.control('talk')
    pro.pro.begun()
    pro.thinking = true
    pro.pro.recorded(true)
    pro.frames.length = all.lines.length = 0
    return { ...all, pro }
  }
  const nothings = (lines: ChiefLine[]) => lines.filter((line) => 'nothing' in line).length

  it('brings what waits first: Chief is told that they said nothing, and the light thinks until it speaks', async () => {
    const { desk, lines, pro } = tapped()
    expect(pro.pro.leads()).toBe(true)
    expect(lines).toEqual([{ nothing: true }])
    // The transcriber's last word on it, by then or a little later, changes nothing.
    pro.pro.heard('', 1_900)
    expect(desk.say(clip({ id: 5 }))).toBe(true)
    await pass(100)
    expect(pro.sentOf('chief.end')).toEqual([])
    expect(pro.sentOf('chief.say')).toEqual([{ t: 'chief.say', id: 5, answer: true, ends: false }])
    expect(lines.at(-1)).toEqual({ said: { id: 5, ok: true } })
    // Once a talk, whoever finds it out.
    pro.pro.begun()
    pro.pro.recorded(true)
    expect(pro.pro.leads()).toBe(false)
    pro.control('nothing')
    expect(nothings(lines)).toBe(1)
  })

  it('is told as soon as nothing was made out, where that is known at once', () => {
    const { lines, pro } = tapped()
    pro.pro.heard('', 200)
    expect(nothings(lines)).toBe(1)
    expect(pro.sentOf('chief.end')).toEqual([])
  })

  // What waits was read out over a question of theirs that was taken for somebody else's: a yes had gone to it (2027-01-02).
  it.each(['the recording is over', 'the Pro says so'])('where a letter was heard nothing that waits is brought, whoever it was from: %s', (how) => {
    const { lines, pro } = tapped()
    pro.words = { text: 'did you', behindMs: 200, listenedMs: 1_000, isFinal: false, unsure: [] }
    pro.pro.listened()
    if (how === 'the Pro says so') pro.control('nothing')
    else { expect(pro.pro.leads()).toBe(false); pro.pro.heard('', 200) }
    expect(nothings(lines)).toBe(0)
  })

  it('a word that is made out after all is what is answered', async () => {
    const { desk, lines, pro } = tapped()
    pro.pro.leads()
    pro.plays = false
    expect(desk.say(clip({ id: 5 }))).toBe(true)
    await pass(100)
    pro.pro.heard('Hello?', 1_900)
    expect(lines.filter((line) => 'said' in line)).toEqual([{ said: { id: 5, ok: false } }])
    const { heard } = lines.find((line) => 'heard' in line) as { heard: { id: string } }
    expect(desk.say(clip({ id: 6, answers: heard.id }))).toBe(true)
  })

  it('the microphone is open again when Chief says nothing to it for six seconds', async () => {
    const { pro } = tapped()
    pro.pro.leads()
    await pass(5_900)
    expect(pro.sentOf('chief.end')).toEqual([])
    await pass(200)
    expect(pro.sentOf('chief.end')).toEqual([{ t: 'chief.end' }])
  })

  it.each<[string, () => FakePro]>([
    ['nothing waits', () => tapped(0).pro],
    ['they shut the microphone for good', () => { const { pro } = tapped(); pro.control('last'); return pro }],
    ['they spoke before', () => { const { pro } = tapped(); pro.pro.heard('Hello?', 300); pro.pro.begun(); pro.pro.recorded(true); return pro }],
    ['Chief began', () => { const { desk, plug } = deskOf(); desk.list(rows(2)); const pro = plug(); pro.pro.begun(); pro.control('over', { by: 'tap' }); desk.say(clip()); return pro }],
    ['they tapped a row', () => { const { desk, plug } = deskOf(); desk.list(rows(2)); const pro = plug(); pro.control('next', { decision: 'd1' }); pro.pro.begun(); pro.pro.recorded(true); return pro }],
  ])('and not when %s', (_name, make) => { expect(make().pro.leads()).toBe(false) })

  it('what Chief says of its own waits for the end of what the Pro hears, too', async () => {
    const { desk, lines, pro } = tapped()
    pro.pro.leads()
    pro.pro.begun()
    pro.thinking = false
    pro.talks = 'chief'
    expect(desk.say(clip({ id: 5 }))).toBe(true)
    await pass(1_500)
    expect(lines.filter((line) => 'said' in line)).toEqual([])
    pro.talks = undefined
    pro.thinking = true
    pro.pro.recorded(true)
    pro.pro.heard('', 300)
    await pass(100)
    expect(pro.sentOf('chief.say').map(({ answer }) => answer)).toEqual([false, true])
    expect(lines.at(-1)).toEqual({ said: { id: 5, ok: true } })
  })
})

describe('a pause in what they say to Chief', () => {
  const perhaps = (lines: ChiefLine[]) => lines.flatMap((line) => ('perhaps' in line ? [line.perhaps] : []))
  const heard = (lines: ChiefLine[]) => lines.flatMap((line) => ('heard' in line ? [line.heard] : []))
  /** They began, and pause: [words] are known by then, [behind] ms of the sound not listened to yet. */
  const paused = (words = 'What waits for me?', { behind = 450, isFinal = false } = {}, over: Partial<ChiefDeskDeps> = {}) => {
    const all = deskOf(over)
    const pro = all.plug()
    pro.pro.begun()
    pro.words = { text: words, behindMs: behind, listenedMs: 0, isFinal, unsure: [] }
    pro.control('pause')
    return { ...all, pro }
  }
  /** The note ends on the Pro, and its words are made out. */
  const ends = (pro: FakePro, text?: string) => {
    pro.thinking = true
    pro.pro.recorded()
    const known = pro.pro.ended()
    if (text !== undefined) pro.pro.heard(text, 300, known)
    return known
  }

  it('is told at once, and is what they said when it was all: the same words, however they are written now', async () => {
    const { desk, lines, pro } = paused()
    const { id, text } = perhaps(lines)[0]!
    expect(text).toBe('What waits for me?')
    // They may still go on: there is nothing to answer yet.
    expect(desk.say(clip({ id: 6, answers: id }))).toBe(false)
    ends(pro)
    await settled()
    expect(heard(lines)).toEqual([])
    pro.pro.heard('what waits, for me', 300)
    expect(heard(lines)).toEqual([{ id, text: 'what waits, for me', ms: 300 }])
    expect(desk.say(clip({ answers: id }))).toBe(true)
    await settled()
    expect(pro.sentOf('chief.say')).toEqual([{ t: 'chief.say', id: 7, answer: true, ends: false }])
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
  })

  it('whose words were sure is over with the note: they are not waited for again, nor told twice', async () => {
    const { desk, lines, pro } = paused('Yes.', { isFinal: true })
    const { id } = perhaps(lines)[0]!
    const known = ends(pro)
    expect(heard(lines)).toEqual([{ id, text: 'Yes.', ms: 0 }])
    desk.say(clip({ answers: id }))
    await settled()
    expect(said(lines)).toEqual([{ said: { id: 7, ok: true } }])
    pro.pro.heard('yes', 300, known)
    expect(heard(lines)).toHaveLength(1)
    // The next note is one of its own.
    pro.note('No.')
    expect(heard(lines)).toHaveLength(2)
  })

  it('that was not the end is told as such: they speak on, or said something else', async () => {
    const more = paused('Yes', {}, {})
    const { id } = perhaps(more.lines)[0]!
    more.pro.control('resume')
    more.pro.words = { text: 'Yes but not Europe', behindMs: 450, listenedMs: 0, isFinal: false, unsure: [] }
    more.pro.pro.listened()
    await settled()
    expect(more.lines.slice(-1)).toEqual([{ speaking: true }])
    expect(more.desk.say(clip({ id: 8, answers: id }))).toBe(false)
    more.pro.control('pause')
    expect(perhaps(more.lines).map(({ text }) => text)).toEqual(['Yes', 'Yes but not Europe'])
    ends(more.pro, 'Yes, but not Europe yet.')
    // Another word at the very end: nothing that was begun stands.
    expect(heard(more.lines)[0]!.id).not.toBe(perhaps(more.lines)[1]!.id)
    expect(more.pro.sentOf('chief.say')).toEqual([])
    // A pause of which nothing was told is resumed in silence.
    const early = paused('', {})
    early.lines.length = 0
    early.pro.control('resume')
    expect(early.lines).toEqual([])
  })

  // The Pro says that they speak on when it was somebody at another desk: what Chief had begun was dropped, and it thought anew.
  it('that a voice in the room ends is still what they said, and its words are sure no more: the last look tells', async () => {
    const { lines, pro } = paused('Yes.', { isFinal: true })
    const { id } = perhaps(lines)[0]!
    pro.control('resume')
    pro.pro.listened()
    const known = ends(pro)
    expect([known, heard(lines)]).toEqual([undefined, []])
    pro.pro.heard('Yes.', 300, known)
    expect(heard(lines)).toEqual([{ id, text: 'Yes.', ms: 300 }])
  })

  it('has sure words only where every sound before it was listened to: "yes" may go on "but not Europe"', async () => {
    const { lines, pro } = paused('Yes.', { isFinal: true })
    pro.control('resume')
    // The next pause, with what they said before it still on its way.
    pro.words = { text: 'Yes.', behindMs: 900, listenedMs: 0, isFinal: true, unsure: [] }
    pro.control('pause')
    const known = ends(pro)
    expect([known, heard(lines)]).toEqual([undefined, []])
    pro.pro.heard('Yes. But not Europe.', 300, known)
    expect(heard(lines).map(({ text }) => text)).toEqual(['Yes. But not Europe.'])
    expect(heard(lines)[0]!.id).not.toBe(perhaps(lines)[0]!.id)
  })

  it('is told once every word before it is there, and no sooner', async () => {
    const { lines, pro } = paused('What waits', { behind: 900 })
    expect(perhaps(lines)).toEqual([])
    await pass(100)
    pro.pro.listened()
    expect(perhaps(lines)).toEqual([])
    pro.words = { text: 'What waits for me?', behindMs: 500, listenedMs: 0, isFinal: false, unsure: [] }
    pro.pro.listened()
    pro.words = { text: 'What waits for me?', behindMs: 100, listenedMs: 0, isFinal: true, unsure: [] }
    pro.pro.listened()
    expect(perhaps(lines).map(({ text }) => text)).toEqual(['What waits for me?'])
    // Sure since: it needs no second look.
    ends(pro)
    expect(heard(lines)).toHaveLength(1)
    // Not in a pause, words are only counted on.
    const talking = deskOf()
    const other = talking.plug()
    other.pro.begun()
    other.words = { text: 'What', behindMs: 0, listenedMs: 0, isFinal: true, unsure: [] }
    other.pro.listened()
    expect(perhaps(talking.lines)).toEqual([])
  })

  // In an office the Pro hears the pause a second late, and the recognizer says nothing more once it has closed a sentence.
  it('is thought about where the recognizer has closed what they said, though it may have listened no further; sure it is not', () => {
    const { lines, pro } = paused('Sure. What is the issue?', { behind: 900, isFinal: true })
    expect(perhaps(lines).map(({ text }) => text)).toEqual(['Sure. What is the issue?'])
    expect(ends(pro)).toBeUndefined()
    // One that is none is told as well: whether it is all of it is what is asked.
    expect(perhaps(paused('Sure. What is', { behind: 900, isFinal: true }).lines)).toHaveLength(1)
    expect(perhaps(paused('Sure.', { behind: 900 }).lines)).toEqual([])
  })

  it('in a note that is taken back, or on a Pro that goes, comes to nothing', async () => {
    for (const over of [(pro: FakePro) => pro.pro.dropped(), (pro: FakePro) => pro.pro.close(), (pro: FakePro) => pro.pro.begun()]) {
      const { desk, lines, pro } = paused()
      over(pro)
      await settled()
      expect(heard(lines)).toEqual([])
      expect(desk.say(clip({ answers: perhaps(lines)[0]!.id }))).toBe(false)
    }
  })
})

describe('a talk', () => {
  const overs = (lines: ChiefLine[]) => lines.flatMap((line) => ('over' in line ? [line.over] : []))
  const logged = (pro: FakePro) => pro.logged.filter((line) => line.startsWith('chief: talk'))

  it('that they begin has one end, told once, with its turns and its time in the log', async () => {
    const { desk, lines, noted, plug } = deskOf()
    const pro = plug()
    pro.control('talk')
    pro.pro.begun()
    pro.note('What waits?')
    desk.say(clip({ answers: noted() }))
    await pass(10_000)
    pro.control('over', { by: 'silence' })
    pro.control('over', { by: 'silence' })
    await settled()
    expect(overs(lines)).toEqual(['silence'])
    expect(logged(pro)).toEqual(['chief: talk over · they began · 2 turns · silence · 10s'])
  })

  it('that Chief begins is one from its first sound, and none where that was refused', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    pro.refuses = true
    desk.say(clip())
    await settled()
    pro.refuses = false
    pro.control('over', { by: 'silence' })
    desk.say(clip({ id: 8 }))
    await settled()
    pro.control('over', { by: 'dance' })
    await settled()
    expect(overs(lines)).toEqual(['silence'])
    expect(logged(pro)).toEqual(['chief: talk over · Chief began · 1 turns · silence · 0s'])
  })

  // They tapped three times to make it stop: what the room had said was answered, and after that it listened again.
  it('a tap that shuts the microphone is told at once, before what they had said; one that the time shut is not, nor by a Pro that does not say', () => {
    for (const [by, told] of [['tap', [{ touch: 'shut' }]], ['time', []], [undefined, []]] as const) {
      const { lines, plug } = deskOf()
      const pro = plug()
      pro.control('talk')
      pro.pro.begun()
      lines.length = 0
      pro.control('last', { by })
      expect(lines, String(by)).toEqual(told)
      pro.pro.recorded(true)
      pro.pro.heard('That is all.', 300)
      expect(lines.slice(told.length), String(by)).toEqual([{ heard: { id: expect.any(String), text: 'That is all.', ms: 300 } }])
      // Shut either way: nothing opens before it is known.
      expect(pro.pro.mayOpen, String(by)).toBe(false)
    }
  })

  it('that a clip ends is over after Chief heard of that clip, though the Pro says both at once', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    pro.plays = false
    desk.say(clip({ ends: true }))
    await settled()
    pro.say({ t: 'chief.played', id: 7, ok: true })
    pro.control('over', { by: 'end' })
    await settled()
    expect(lines.slice(-2)).toEqual([{ said: { id: 7, ok: true } }, { over: 'end' }])
    // Nothing is open any more.
    pro.talks = 'chief'
    expect(desk.say(clip({ id: 8 }))).toBe(false)
  })

  it.each<[string, (all: { pro: FakePro; desk: ChiefDesk; setQuiet: (is: boolean) => void }) => void]>([
    ['the computer is locked', ({ pro }) => pro.pro.sleep(true)],
    ['Chief is set quiet', ({ setQuiet }) => setQuiet(true)],
    ['it is unplugged', ({ pro }) => pro.pro.close()],
    ['Chief ends', ({ desk }) => desk.went()],
  ])('is lost as %s, and told once', async (_name, end) => {
    const { desk, lines, noted, plug, setQuiet } = deskOf()
    const pro = plug()
    pro.control('talk')
    pro.note('Yes?')
    end({ pro, desk, setQuiet })
    await settled()
    expect(overs(lines)).toEqual(['lost'])
    expect(desk.say(clip({ answers: noted() }))).toBe(false)
    pro.control('over', { by: 'silence' })
    await pass(200_000)
    expect(overs(lines)).toEqual(['lost'])
  })

  it('whose end was lost on the way is over as the next begins, or after a minute and a half of nothing', async () => {
    const { lines, plug } = deskOf()
    const pro = plug()
    pro.control('talk')
    pro.control('talk')
    await settled()
    expect(lines).toEqual([{ touch: 'talk' }, { over: 'lost' }, { touch: 'talk' }])
    // A note to an agent can take long: the talk goes on after it.
    pro.talks = 'chief'
    await pass(300_000)
    pro.talks = undefined
    expect(overs(lines)).toHaveLength(1)
    await pass(90_000)
    expect(overs(lines)).toEqual(['lost', 'lost'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('goes on over each keepalive, on a Pro that shows quiet too, which says so again every time', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    pro.control('quiet')
    pro.control('next')
    for (let i = 0; i < 3; i++) {
      await pro.pro.ready()
      pro.control('quiet')
      await pass(15_000)
    }
    expect(overs(lines)).toEqual([])
    expect(desk.say(clip())).toBe(true)
  })

  it('goes on while a note to an agent is recorded, and a clip that waits behind it is not lost', async () => {
    const { desk, lines, noted, plug } = deskOf()
    const pro = plug()
    pro.plays = false
    pro.note('And the button?')
    desk.say(clip({ answers: noted() }))
    await settled()
    pro.talks = 'agent'
    await pass(120_000)
    pro.talks = undefined
    await pass(5_000)
    expect(said(lines)).toEqual([])
    pro.say({ t: 'chief.played', id: 7, ok: true })
    await settled()
    expect([said(lines), overs(lines)]).toEqual([[{ said: { id: 7, ok: true } }], []])
    // One that comes while they record is taken too, for after the note. Outside a talk Chief begins none then.
    await pass(30_000)
    pro.talks = 'agent'
    expect(desk.say(clip({ id: 8 }))).toBe(true)
    pro.control('over', { by: 'tap' })
    expect(desk.say(clip({ id: 9 }))).toBe(false)
  })

  it('in which they say nothing at first has Chief bring what waits, over an open microphone', async () => {
    const { desk, lines, plug } = deskOf()
    const pro = plug()
    pro.control('quiet')
    pro.control('talk')
    pro.talks = 'chief'
    pro.unheard = true
    // They lead: Chief says nothing by itself before that.
    expect(desk.say(clip())).toBe(false)
    pro.control('nothing')
    expect(desk.say(clip({ id: 8, about: 'd1' }))).toBe(true)
    await settled()
    expect(pro.sentOf('chief.say')).toEqual([{ t: 'chief.say', id: 8, answer: false, about: 'd1', ends: false }])
    expect(said(lines)).toEqual([{ said: { id: 8, ok: true } }])
  })
})

describe('two Pros, one talk', () => {
  const overs = (lines: ChiefLine[]) => lines.flatMap((line) => ('over' in line ? [line.over] : []))

  it('a tap on the other takes it over: here it is over at once, and Chief hears that before the tap', async () => {
    const { desk, deps, lines, noted, plug } = deskOf()
    const [one, two] = [plug(), plug()]
    one.control('talk')
    one.note('What waits?')
    const answers = noted()
    lines.length = 0
    two.control('next')
    expect(lines).toEqual([{ over: 'elsewhere' }, { touch: 'next', decision: 'd1' }])
    expect([one.sentOf('chief.over'), two.sentOf('chief.over')]).toEqual([[{ t: 'chief.over' }], []])
    // What it was asked there is answered nowhere; the row is, where it was tapped.
    expect(desk.say(clip({ id: 1, answers }))).toBe(false)
    expect(desk.say(clip())).toBe(true)
    await settled()
    expect([one.sentOf('chief.say').length, two.sentOf('chief.say').length]).toEqual([0, 1])
    expect(deps.talking.mock.calls).toEqual([[true], [false], [true]])
  })

  it('one taken over at another computer is over on every Pro here, and says nothing where none was', async () => {
    const { desk, lines, plug } = deskOf()
    const [one, two] = [plug(), plug()]
    one.plays = false
    one.control('talk')
    desk.say(clip())
    await settled()
    lines.length = 0
    desk.over()
    desk.over()
    expect(lines).toEqual([{ said: { id: 7, ok: false } }, { over: 'elsewhere' }])
    expect([one.sentOf('chief.over').length, two.sentOf('chief.over').length]).toEqual([1, 0])
    // Its own word on the same end comes late.
    one.control('over', { by: 'silence' })
    expect(overs(lines)).toHaveLength(1)
  })

  it('the last that is unplugged is told of: they are not to be spoken to here any more', () => {
    const { deps, plug } = deskOf()
    const [one, two] = [plug(), plug()]
    one.pro.close()
    expect(deps.left).not.toHaveBeenCalled()
    two.pro.close()
    two.pro.close()
    expect(deps.left).toHaveBeenCalledOnce()
  })

  it('Chief begins on the Pro they touched last and on no other, and only where they are', async () => {
    const { desk, deps, plug, setQuiet } = deskOf()
    const [one, two] = [plug(), plug()]
    // The one that came last, until they touch one.
    desk.say(clip({ id: 1 }))
    await settled()
    two.control('over', { by: 'silence' })
    one.control('seen')
    desk.say(clip({ id: 2 }))
    await settled()
    one.control('over', { by: 'silence' })
    two.pro.here()
    expect(deps.here).toHaveBeenCalledTimes(2)
    setQuiet(true)
    expect(desk.say(clip({ id: 3 }))).toBe(false)
    setQuiet(false)
    deps.mayBegin.mockReturnValue(false)
    expect(desk.say(clip({ id: 4 }))).toBe(false)
    expect([one, two].map((pro) => pro.sentOf('chief.say').map(({ id }) => id))).toEqual([[2], [1]])
    // Theirs is no talk of Chief's: it goes on wherever they are held to be.
    two.control('talk')
    expect(desk.say(clip({ id: 5 }))).toBe(true)
  })
})
