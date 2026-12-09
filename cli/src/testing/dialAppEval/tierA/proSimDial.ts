/**
 * The Harness Pro for tier A: its own firmware built for the host (devices/harness-pro/firmware/test/pro_sim.c), a
 * process this dial drives one JSON line at a time on virtual time (docs/plans/2026-12-07-pro-app-eval-design.md, "The
 * Pro sim" and "Tier A, Pro"). The devices' real CableFleet finds it through `discover` and opens it through `open`, as
 * the round's LoopbackDial; what they write to the port goes to the sim as `rx`, and what the sim writes comes back to
 * them. A step is a gesture on the Pro's glass, laid out on the screen it shows, each touch at its own virtual time.
 */
import type { ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import type { Socket } from 'node:net'
import { delimiter, join } from 'node:path'
import { vi } from 'vitest'
import type { CableFleetOptions } from '../../../cable/cableFleet.js'
import { CableDecoder, CableType, encodeCableFrame } from '../../../cable/cableFrame.js'
import { SWIPE_REST_MS, type CablePort } from '../../../cable/cableSession.js'
import { SYSTEM_FOLDERS } from '../../testPath.js'
import type { ProScreen, ProView, Seen } from '../types.js'
import { LostFrames, type TierADial } from './dial.js'

const PORT_PATH = '/dev/eval-pro'
/** A step the sim does not answer within this much real time is a fault (design, "Faults are a gate"). */
const ANSWER_WITHIN_MS = 5_000
/** The end of the sim's stderr, kept for a fault: a sanitizer's report ends there. */
const STDERR_KEPT = 4_096
/** Between a contact's points, as pod_glue's own tests space a tap's down and up (test_ph_glue.c `tap_`). A swipe's five
 *  points then take 250 ms, under the daemon's SWIPE_REST_MS: an agent swiped past on the way to another is no rest on
 *  it, as a hand's quick turns of the round are not, and the last swipe rests (`reach`). */
const POINT_MS = 50
/** A pick's ring opens its room within POD_LANDING_MS, or the Pro gives the pick up (pod_glue.h). */
const LANDING_MS = 5_000
/** The nav stack holds four frames at most (pod_nav.c `push`): as many swipes up reach Home from anywhere they can. */
const NAV_DEPTH = 4
/** A Needs you card that came by itself takes no touch this long (pod/needs.h HT_NEEDS_DEAD_MS). */
const CARD_DEAD_MS = 700
/** Home's pages before the app cards (pod_view.h): the Notices card, the Working card and, on the app list with a
 *  Harness window, the Harness card. */
const HOME_LEAD = 3
/** The texts a gesture that cannot reach its target names: the top of the screen says where the Pro is. */
const LOST_TEXTS = 6

/** One touch sample on the 720 x 720 glass. */
type Point = readonly [down: boolean, x: number, y: number]
/** A sideways swipe, 360 px in 200 ms as test_pro_sim.sh draws one: far, wide and fast enough for pod_glue.c `swiped`.
 *  Its height is clear of the top band and the toast (y < 142), the Working card's pets (256..536) and the bottom zone
 *  (620 and below), which would each take the contact. Leftward goes to the next agent or Home card. */
const SWIPE_Y = 580
const NEXT: readonly Point[] = [[true, 600, SWIPE_Y], [true, 480, SWIPE_Y], [true, 360, SWIPE_Y], [true, 240, SWIPE_Y], [false, 240, SWIPE_Y]]
const PREV: readonly Point[] = NEXT.map(([down, x, y]): Point => [down, 720 - x, y])
/** Up from the bottom zone (POD_BOTTOM_Y 620) past POD_EDGE_SWIPE (80 px), straight up: Home from a room or a recap, a
 *  card set aside, the Inbox closed (pod_glue.c `pod_ui_touch`). The finger moves to where it lifts: a lift's own point
 *  is not read (pro_touch_feed keeps the last move's). */
const UP_FROM_BOTTOM: readonly Point[] = [[true, 360, 690], [true, 360, 640], [true, 360, 600], [true, 360, 560], [false, 360, 560]]
/** Down the middle of the agent screen, between the top band and the bottom zone: the host's pane scrolls. */
const DRAG: readonly Point[] = [[true, 360, 300], [true, 360, 340], [true, 360, 380], [true, 360, 420], [false, 360, 420]]
/** The middle of the glass: on the agent screen a tap there talks, and on Talk it sends. */
const MIDDLE: readonly Point[] = [[true, 360, 360], [false, 360, 360]]
/** The agent screen's header, the top band (y < POD_BAR_H 72, pod_glue.h): a tap there opens the agent's app (#4844).
 *  Left of the Needs you band (ph_chrome.c ph_band, x 235..485 from the top edge: a tap on it reopens the card, #4816),
 *  above another agent's notice toast (ph_toast.c, from y 24: a tap on it opens Notices) and the recap's bubble
 *  (ph_recap.c, from y 40 at the highest): no hit of the agent screen covers it. */
export const HEADER_TAP = [120, 12] as const
const HEADER: readonly Point[] = [[true, ...HEADER_TAP], [false, ...HEADER_TAP]]
const tapOn = (hit: ProScreen['hits'][number]): readonly Point[] => {
  const x = hit.x + Math.floor(hit.w / 2), y = hit.y + Math.floor(hit.h / 2)
  return [[true, x, y], [false, x, y]]
}

/** The screens that show one agent: the face's `active` is theirs. */
const ROOM: ReadonlySet<ProView> = new Set(['agent', 'recap', 'talk'])

type Answer = Record<string, unknown>
/** The sim's screen, as `screen` answers it and each answer that drew carries it: ProScreen with the card's rows whole. */
type SimScreen = Omit<ProScreen, 'card'> & { card: { up: boolean; rows: Array<{ id: string }> } }
interface Waiting { step: string; answered(answer: Answer): void; failed(error: Error): void }
interface Link { onData(chunk: Buffer): void; onClosed(why: string): void; open: boolean }
export interface ProSimDialOptions {
  /** The built sim (proSim.ts buildProSim). */
  bin: string
  /** The virtual time: the Pro's clock is the time since the dial was made. */
  now: () => number
  /** The World's settle: a gesture's touches are spread over virtual time through it. */
  settle: (ms: number, until?: () => boolean) => Promise<void>
  /** Where a gesture that cannot reach its target saves the Pro's screen, `<n>.png`. */
  shots?: string
  answerWithinMs?: number
}

/** A command the I/O answers for itself (the daemon's bytes, a wake, a look): its fault is recorded, and the next call
 *  that waits on the Pro throws it. */
const unawaited = (): void => {}

export class ProSimDial implements TierADial {
  readonly frames: Seen['frames'] = []
  readonly faces: Seen['faces'] = []
  /** What the Pro wrote to the daemon. */
  readonly sent: NonNullable<Seen['sent']> = []
  readonly cable: Partial<CableFleetOptions>
  /** Welcomed since the port last opened. */
  welcomed = false
  /** Where the scenario is, as the driver says: a fault names it before the command the sim was answering. */
  doing = 'start'
  private readonly t0: number
  private readonly answerWithinMs: number
  private readonly started: Promise<void>
  private child: ChildProcess | undefined
  private exited: Promise<void> = Promise.resolve()
  /** Commands written and not answered yet, in order: the sim answers each with one line. */
  private readonly waiting: Waiting[] = []
  /** Lines asked for before the process was there. */
  private readonly unwritten: string[] = []
  private out = ''
  private stderr = ''
  /** The step that met a fault, and why. */
  private fault: string | undefined
  private closing = false
  private plugged = false
  private link: Link | undefined
  private wake: ReturnType<typeof setTimeout> | undefined
  private lastScreen = ''
  private shots = 0
  private readonly fromPro = new CableDecoder()
  private readonly losses = new LostFrames()

  constructor(private readonly opts: ProSimDialOptions) {
    this.t0 = opts.now()
    this.answerWithinMs = opts.answerWithinMs ?? ANSWER_WITHIN_MS
    this.cable = {
      discover: async () => (this.plugged ? [{ path: PORT_PATH, vendorId: 0x303a, productId: 0x1001, serialNumber: 'EVAL-PRO' }] : []),
      open: async (_path, onData, onClosed) => {
        // As a serial port that is gone fails to open.
        if (!this.plugged) throw new Error('the Pro is not plugged in')
        return this.opened(onData, onClosed)
      },
      inUse: async () => false,
      canUseUsb: () => true,
      reset: async () => false,
    }
    this.started = this.start()
    // The Pro's clock runs from its start: its first wakes are due at 0.
    this.tick()
  }

  get pid(): number | undefined {
    return this.child?.pid
  }

  pending(): number {
    return this.waiting.length
  }

  faults(): Array<{ step: string; stderr: string }> {
    return this.fault === undefined ? [] : [{ step: this.fault, stderr: this.stderr }]
  }

  /**
   * The Pro's start (docs/plans/2026-12-07-pro-app-eval-design.md, "Tier A, Pro"): its Home lists the apps once the
   * devices send the first `apps` frame, and only an app with agents has a card to pick (POD_A_PICK_APP), so a page empty
   * at start leaves the Pro on Home. Otherwise the person picks it, and its room opens once the devices send its ring.
   * Each wait is bounded by `withinMs` of virtual time.
   */
  async openRoom(page: string, withinMs: number): Promise<void> {
    // The latest: the devices send the apps again as agents come, so the first may count none of the page's yet.
    const apps = (): Record<string, unknown> | undefined => this.frames.findLast((f) => f.message.t === 'apps')?.message
    await this.opts.settle(withinMs, () => apps() !== undefined)
    const sent = apps()
    if (sent === undefined) throw new Error(`open ${page}: the devices sent no apps within ${withinMs} ms`)
    const listed = sent.apps as Array<{ id: string; count: number }> | undefined
    if (!listed?.some((app) => app.id === page && app.count > 0)) return
    await this.pick(page)
    await this.opts.settle(withinMs, () => this.faces.at(-1)?.page === page)
    if (this.faces.at(-1)?.page !== page) {
      throw await this.lost(`open ${page}: its room did not open within ${withinMs} ms`, await this.screen('open'))
    }
  }

  /** As the person picks an app: Home, Apps on the pill when Home shows Harness's tabs, then a swipe at a time past the
   *  Notices, Working and Harness cards to the app's card, then a tap on it (ph_overview.c). The room opens once the
   *  daemon sends the app's ring. */
  async pick(app: string): Promise<void> {
    let screen = await this.toHome('pick')
    if (!screen.hits.some((h) => h.action === 'pick_app')) {
      const pill = screen.hits.find((h) => h.action === 'home_apps')
      if (pill) {
        await this.contact(tapOn(pill), 'pick')
        screen = await this.screen('pick')
      }
    }
    const order = screen.apps.map((a) => a.id)
    for (let swipes = 0; ; swipes++) {
      const card = screen.hits.find((h) => h.action === 'pick_app')
      if (card?.id === app) return this.contact(tapOn(card), 'pick')
      if (swipes === order.length + HOME_LEAD) throw await this.lost(`pick ${app}: Home shows no card of it`, screen)
      await this.contact(card && order.indexOf(card.id) > order.indexOf(app) ? PREV : NEXT, 'pick')
      screen = await this.screen('pick')
    }
  }

  async home(): Promise<void> {
    await this.toHome('home')
  }

  async swipe(agentId: string): Promise<void> {
    await this.reach(agentId, 'swipe')
  }

  /**
   * The swipe that lands on the agent, then a tap on its screen's header, which sends `agent.open` with no reason, as the
   * round's tap does (#4844): a tap below the header talks (pod_glue.c `talk_target`), and since #4786 the swipe's own
   * open is a rest, its pane shown and its app not raised (cableSession.ts). On the agent already shown, the header tap
   * alone.
   */
  async tap(agentId: string): Promise<void> {
    await this.reach(agentId, 'tap')
    await this.contact(HEADER, 'tap')
  }

  async stroke(): Promise<void> {
    const screen = await this.uncovered('stroke')
    const view = screen.stack.at(-1)?.view
    if (view !== 'agent' && view !== 'recap') throw await this.lost('stroke: no agent screen to drag', screen)
    await this.contact(DRAG, 'stroke')
  }

  /** A tap on the agent screen opens Talk and starts the recording, the PCM is what the microphone heard, and a tap on
   *  Talk sends it (pod_glue.c `talk_fire`, ph_talk.c). */
  async voice(pcm: Buffer[]): Promise<void> {
    const view = (await this.uncovered('voice')).stack.at(-1)?.view
    // With no agent screen on the glass (Home, where the round shows the agent) nothing talks: the words reach nobody and
    // the voice check scores the Pro's loss, saying it sent no voice.begin (checks.ts voiceParts).
    if (view !== 'agent' && view !== 'recap') return
    await this.contact(MIDDLE, 'voice')
    // The firmware refuses some talks itself (an app that takes no voice, a question to answer first) and says why on
    // the glass, which the faces hold: then there is no recording to feed.
    if ((await this.screen('voice')).stack.at(-1)?.view !== 'talk') return
    for (const chunk of pcm) await this.timed({ pcm: chunk.toString('base64') }, 'voice')
    await this.contact(MIDDLE, 'voice')
  }

  lose(t: string, count: number): void {
    this.losses.lose(t, count)
  }

  unlost(): string[] {
    return this.losses.unlost()
  }

  /** The cable pulled: the host goes, then the port closes under the daemon, and discovery finds no Pro. */
  async unplug(): Promise<void> {
    this.plugged = false
    await this.timed({ host: false }, 'unplug')
    this.drop('the Pro was unplugged')
  }

  /** Plugged in: a host drives the port, and the fleet's next scan finds it. */
  async replug(): Promise<void> {
    await this.timed({ host: true }, 'replug')
    this.plugged = true
  }

  /** Ends the sim, and resolves once its process is gone. */
  async close(): Promise<void> {
    this.closing = true
    clearTimeout(this.wake)
    const closed = new Error('the Pro sim is closed')
    for (const waiting of this.waiting.splice(0)) waiting.failed(closed)
    await this.started
    this.child?.kill('SIGKILL')
    await this.exited
  }

  private async start(): Promise<void> {
    // The one process tier A starts (refuseProcesses.ts): its spec refuses node:child_process, so the actual one is used.
    const { spawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    if (this.closing) return
    // PATH alone: a host's ASAN_OPTIONS or UBSAN_OPTIONS would change what the sim reports, and so the gate. The system's
    // folders, not the process's: the world empties its PATH (world.ts), and the sanitizer runs its symbolizer (atos,
    // llvm-symbolizer) by name to name a report's lines.
    const child = spawn(this.opts.bin, [], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: SYSTEM_FOLDERS.join(delimiter) } })
    this.child = child
    this.exited = new Promise((done) => {
      child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
        this.fail(signal ? `it ended by ${signal}` : `it exited with code ${code}`)
        done()
      })
    })
    child.on('error', (error: NodeJS.ErrnoException) => this.fail(`it did not start: ${error.code ?? error.message}`))
    // A write to a sim that died fails with EPIPE: its close records the fault, so the write's own error adds nothing.
    child.stdin!.on('error', unawaited)
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => this.read(chunk))
    // The stream's idle timeout runs on Node's own timers, which the fake clock leaves real: the answer bound is real
    // time, while the virtual clock waits on the answer.
    child.stdout!.on('timeout', () => { if (this.waiting.length > 0) this.fail(`no answer within ${this.answerWithinMs} ms`) })
    child.stderr!.setEncoding('utf8')
    child.stderr!.on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-STDERR_KEPT) })
    for (const line of this.unwritten.splice(0)) child.stdin!.write(line)
    if (this.waiting.length > 0) this.stdout?.setTimeout(this.answerWithinMs)
  }

  /** A pipe to a child is a socket, whose idle timeout is the answer bound. */
  private get stdout(): Socket | undefined {
    return (this.child?.stdout ?? undefined) as Socket | undefined
  }

  /** The Pro's clock: ms since the dial was made. */
  private clock(): number {
    return this.opts.now() - this.t0
  }

  /** One command, its answer the next line the sim writes. `answered` runs as it lands, before anything else is read. */
  private ask(command: Answer, step: string, answered?: (answer: Answer) => void): Promise<Answer> {
    if (this.fault !== undefined) return Promise.reject(this.stopped())
    if (this.closing) return Promise.reject(new Error('the Pro sim is closed'))
    return new Promise((resolve, reject) => {
      this.waiting.push({ step, answered: (answer) => { answered?.(answer); resolve(answer) }, failed: reject })
      if (this.waiting.length === 1) this.stdout?.setTimeout(this.answerWithinMs)
      const line = `${JSON.stringify(command)}\n`
      if (this.child) this.child.stdin!.write(line)
      else this.unwritten.push(line)
    })
  }

  /** A command at the Pro's time now: what it wrote meanwhile goes to the daemon, and its next wake is set. */
  private timed(command: Answer, step: string): Promise<Answer> {
    return this.ask({ at: this.clock(), ...command }, step, this.landed)
  }

  private async screen(step: string): Promise<ProScreen> {
    return proScreen(await this.ask({ screen: true }, step) as unknown as SimScreen)
  }

  private tick(): void {
    this.timed({}, 'wake').catch(unawaited)
  }

  private readonly landed = (answer: Answer): void => {
    // The screen this answer drew, which it carries (pro_sim.c `answer`), recorded before the daemon hears what it sent.
    if (answer.drawn === true) this.look(answer.screen as SimScreen)
    for (const frame of answer.tx as string[]) this.wrote(Buffer.from(frame, 'base64'))
    clearTimeout(this.wake)
    const next = answer.next as number | null
    this.wake = next === null ? undefined : setTimeout(() => this.tick(), Math.max(0, next - this.clock()))
  }

  private wrote(bytes: Buffer): void {
    this.fromPro.feed(bytes, (frame) => {
      if (frame.type === CableType.Json) {
        this.sent.push({ at: this.opts.now(), message: JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Answer })
      }
    })
    if (this.link?.open) this.link.onData(bytes)
  }

  /** The face, recorded when the screen changed. */
  private look(answer: SimScreen): void {
    const screen = proScreen(answer)
    const seen = JSON.stringify(screen)
    if (seen === this.lastScreen) return
    this.lastScreen = seen
    this.faces.push({ at: this.opts.now(), page: pageOf(screen), tiles: ringOf(screen), active: activeOf(screen), refused: 0, screen })
  }

  private read(chunk: string): void {
    this.out += chunk
    for (let end = this.out.indexOf('\n'); end >= 0; end = this.out.indexOf('\n')) {
      const line = this.out.slice(0, end)
      this.out = this.out.slice(end + 1)
      this.answer(line)
    }
  }

  private answer(line: string): void {
    if (this.fault !== undefined) return
    let answer: Answer
    try {
      answer = JSON.parse(line) as Answer
    } catch {
      return this.fail('an answer that is not JSON')
    }
    // A sanitizer's death writes this last line, whatever was asked (pro_sim.c `on_sanitizer_death`).
    if (typeof answer.fault === 'string') return this.fail(`a ${answer.fault} fault`)
    const waiting = this.waiting.shift()
    if (!waiting) return this.fail('an answer nobody asked for')
    if (this.waiting.length === 0) this.stdout?.setTimeout(0)
    waiting.answered(answer)
  }

  /** The first fault stops the Pro: the step it met fails, every later one throws at once, and the process is ended. */
  private fail(why: string): void {
    if (this.fault !== undefined || this.closing) return
    this.fault = `${this.doing}, ${this.waiting[0]?.step ?? 'idle'}: ${why}`
    clearTimeout(this.wake)
    this.stdout?.setTimeout(0)
    this.child?.kill('SIGKILL')
    const stopped = this.stopped()
    for (const waiting of this.waiting.splice(0)) waiting.failed(stopped)
    // A board whose firmware stopped is gone from its port.
    this.plugged = false
    this.drop(`the Pro sim stopped at ${this.fault}`)
  }

  private stopped(): Error {
    return new Error(`the Pro sim stopped at ${this.fault}`)
  }

  private drop(why: string): void {
    const link = this.link
    this.welcomed = false
    if (!link?.open) return
    link.open = false
    link.onClosed(why)
  }

  private opened(onData: Link['onData'], onClosed: Link['onClosed']): CablePort {
    const link: Link = { onData, onClosed, open: true }
    this.link = link
    this.welcomed = false
    const decoder = new CableDecoder()
    const dial = this
    return {
      path: PORT_PATH,
      get isOpen() { return link.open },
      async write(bytes) {
        // Bytes to a closed port reach no board.
        if (!link.open) return
        // Frame by frame, each once it is whole: a lost frame's bytes never reach the board, and every other frame reaches
        // it in order as the daemon wrote it (its own encodeCableFrame), one split across writes too. Passing a write on
        // raw unless it held a lost frame sent the board the tail of a frame whose head shared a write with a lost one.
        const rx: Uint8Array[] = []
        decoder.feed(Buffer.from(bytes), (frame) => {
          if (frame.type === CableType.Json) {
            const message = JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Answer
            if (dial.losses.drops(message)) return
            dial.frames.push({ at: dial.opts.now(), message })
            if (message.t === 'welcome') dial.welcomed = true
          }
          rx.push(encodeCableFrame(frame.type, frame.payload))
        })
        if (rx.length > 0) dial.timed({ rx: Buffer.concat(rx).toString('base64') }, 'rx').catch(unawaited)
      },
      async close(why = 'closed') {
        if (!link.open) return
        link.open = false
        // A serial link says its own close.
        link.onClosed(why)
      },
    }
  }

  /** Up from the bottom until Home is on the glass, for the gesture `step` names. */
  private async toHome(step: string): Promise<ProScreen> {
    let screen = await this.screen(step)
    for (let swipes = 0; screen.stack.length > 1 || screen.card.up; swipes++) {
      if (swipes === NAV_DEPTH) throw await this.lost(`${step}: Home did not come`, screen)
      await this.contact(UP_FROM_BOTTOM, step)
      screen = await this.screen(step)
    }
    return screen
  }

  /** What is under the Needs you card, for the gesture `step` names: over the card a sideways swipe pages its rows and
   *  a tap or a drag is its own, so the person reads the card, then sets it aside, up from the bottom (pod_glue.c
   *  `card_lift`). */
  private async uncovered(step: string): Promise<ProScreen> {
    const screen = await this.screen(step)
    if (!screen.card.up) return screen
    await this.opts.settle(CARD_DEAD_MS)
    await this.contact(UP_FROM_BOTTOM, step)
    const under = await this.screen(step)
    if (under.card.up) throw await this.lost(`${step}: the Needs you card stayed up`, under)
    return under
  }

  /**
   * The agent's room, then a swipe at a time toward its row until the Pro shows it, at most the ring's length, then the
   * round's rest. The app's room is picked first when the Pro is not in a room, or is in another app's; a Recent or tab
   * room is swiped as it is, as the person would.
   */
  private async reach(agentId: string, step: string): Promise<void> {
    let screen = await this.uncovered(step)
    // The daemon names the app of each row it sends a Pro as its host (cableSession.ts, appFilter).
    const host = this.frames.findLast((f) => f.message.t === 'agent' && f.message.id === agentId)?.message.host
    if (typeof host !== 'string') throw await this.lost(`${step} to ${agentId}: no app holds it`, screen)
    const top = screen.stack.at(-1)
    if (!top || !ROOM.has(top.view) || (top.tab === 'app' && top.tabId !== host)) {
      await this.pick(host)
      await this.opts.settle(LANDING_MS, () => this.faces.at(-1)?.page === host && this.faces.at(-1)?.active !== null)
      screen = await this.screen(step)
      if (activeOf(screen) === null) throw await this.lost(`${step} to ${agentId}: the room of ${host} did not open`, screen)
    }
    const ring = ringOf(screen)
    for (let swipes = 0; activeOf(screen) !== agentId; swipes++) {
      if (swipes === Math.max(ring.length, 1)) throw await this.lost(`${step} to ${agentId}: ${swipes} swipes did not reach it`, screen)
      const to = ring.indexOf(agentId), from = ring.indexOf(activeOf(screen) ?? '')
      await this.contact(to >= 0 && from >= 0 && to < from ? PREV : NEXT, step)
      screen = await this.screen(step)
    }
    await this.opts.settle(SWIPE_REST_MS)
  }

  /** A finger on the glass: each point at its own virtual time, the world running in between. */
  private async contact(points: readonly Point[], step: string): Promise<void> {
    for (const [down, x, y] of points) {
      await this.opts.settle(POINT_MS)
      const at = this.clock()
      await this.ask({ at, touch: [[down, x, y, at]] }, step, this.landed)
    }
  }

  /** A gesture that cannot reach its target: what the Pro shows, and its picture when there is a folder for it. */
  private async lost(what: string, screen: ProScreen): Promise<Error> {
    const shots = this.opts.shots
    if (shots !== undefined) {
      // Under shots by construction: a counter's name in it.
      mkdirSync(shots, { recursive: true })
      await this.ask({ png: join(shots, `${++this.shots}.png`) }, 'png')
    }
    const stack = screen.stack.map((f) => [f.view, f.tab, f.tabId, f.agent].filter(Boolean).join(' ')).join(' > ')
    const texts = screen.runs.flatMap((r) => (r.text ? [r.text] : [])).slice(0, LOST_TEXTS).join(' | ')
    return new Error(`${what}; the Pro shows ${stack}: ${texts}`)
  }
}

/** The sim's screen as the checks read it: the card's rows by id, and no empty tab id (Recent's) or agent. */
function proScreen(answer: SimScreen): ProScreen {
  return {
    stack: answer.stack.map(({ view, tab, tabId, agent }) => ({ view, ...(tab ? { tab } : {}), ...(tabId ? { tabId } : {}),
      ...(agent ? { agent } : {}) })),
    card: { up: answer.card.up, rows: answer.card.rows.map((row) => row.id) },
    appShown: answer.appShown,
    apps: answer.apps,
    hits: answer.hits,
    runs: answer.runs,
  }
}

/** The app of the room shown, `recent`, `tabs` for a window tab's, or `home` with no room under the top screen. */
function pageOf(screen: ProScreen): string {
  const frame = screen.stack.findLast((f) => f.tab !== undefined)
  if (!frame) return 'home'
  return frame.tab === 'app' ? frame.tabId ?? '' : frame.tab === 'recent' ? 'recent' : 'tabs'
}

/** The agent on the glass: an agent screen's, a recap's, or the one Talk speaks to. */
function activeOf(screen: ProScreen): string | null {
  const top = screen.stack.at(-1)
  return top && ROOM.has(top.view) ? top.agent ?? null : null
}

/** The shown app's ring, as the model lists it for its room. */
function ringOf(screen: ProScreen): string[] {
  return screen.apps.find((a) => a.id === screen.appShown)?.agents.map((a) => a.id) ?? []
}
