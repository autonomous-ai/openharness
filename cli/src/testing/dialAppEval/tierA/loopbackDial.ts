/**
 * The round dial for tier A, on a loopback port both ends of which are in this process, as cableSession.spec.ts's
 * LoopbackPort is: the devices' real CableFleet finds it through its `discover` and opens it through its `open`, and it
 * speaks the cable protocol with the daemon's own frame codec, greeting, asking and forgetting as the round dial's
 * firmware does (devices/harness-device/firmware/main/cable_client.c). It keeps what the glass would show with the
 * firmware's carousel model (testing/dialCarousel.ts), and records every frame it hears or sends and every face it shows
 * at the virtual time it happened.
 */
import type { CableFleetOptions } from '../../../cable/cableFleet.js'
import { CableDecoder, CableType, encodeCableFrame } from '../../../cable/cableFrame.js'
import type { CablePort } from '../../../cable/cableSession.js'
import { hostDisplayName } from '../../../cable/hosts/hostDetect.js'
import { CAROUSEL_REFRESH_MS, DialCarousel, type DialMessage } from '../../dialCarousel.js'
import type { Seen } from '../types.js'
import { LostFrames, type TierADial } from './dial.js'

const PORT_PATH = '/dev/eval-dial'
/** The firmware greets every 2 s until it is welcomed, then every 15 s, a keepalive (`HELLO_ALONE_MS`,
 *  `HELLO_SESSION_MS`): each next greeting is set as one goes, by whether it was welcomed then. */
const GREET_ALONE_MS = 2_000
const GREET_WELCOMED_MS = 15_000
const VOICE_RATE = 16_000
/** How long the hint under the face shows (ui_habitat.c `voice_retry_until`). */
const HINT_MS = 2_000
/**
 * As the round dial's firmware greets (`send_hello`), with no `fw`: a greeting that names one has the daemon read the
 * firmware manifest over the network for an update to offer (cableHost.ts firmwareFor), and tier A reaches no network.
 * Its settings are a dial fresh from its box (ui_habitat.c `ui_settings_read`); it holds no pet pack.
 */
const HELLO: DialMessage = {
  t: 'hello', product: 'harness', proto: 3, appFilter: 'v1', questionTier: 'v1', hw: 'eval', mac: 'e2:e0:00:00:0e:a1',
  settings: { brightness: 40, character: 2, face: 466, muted: false, quiet: false, straightTitle: true, focusFace: false,
    scrollReversed: false, round: true, voiceLang: 'en' },
  pets: 2, petIds: [],
}

/** The dial's end of an open port. */
interface Link { onData(chunk: Buffer): void; onClosed(why: string): void; open: boolean }

export class LoopbackDial implements TierADial {
  readonly frames: Seen['frames'] = []
  readonly faces: Seen['faces'] = []
  readonly sent: NonNullable<Seen['sent']> = []
  readonly cable: Partial<CableFleetOptions>
  /** Welcomed since the port last opened. */
  welcomed = false
  /** The app whose ring the daemon last said it shows (`apps`'s `shown`): the face's page. */
  private page = ''
  /** Each agent's last row: its caps letters, absent for all of them (cable_client.c `caps_of`), and its host. */
  private readonly rows = new Map<string, { caps?: string; host?: string }>()
  /** The line under the face, '' for none. */
  private hint = ''
  private hintEnds: ReturnType<typeof setTimeout> | undefined
  private plugged = false
  private link: Link | undefined
  private carousel = new DialCarousel()
  private uploads = 0
  private readonly losses = new LostFrames()

  /** `now`: the virtual time each frame and face is recorded at. */
  constructor(private readonly now: () => number) {
    this.cable = {
      discover: async () => (this.plugged ? [{ path: PORT_PATH, vendorId: 0x303a, productId: 0x1001, serialNumber: 'EVAL-DIAL' }] : []),
      open: async (_path, onData, onClosed) => {
        // As a serial port that is gone fails to open.
        if (!this.plugged) throw new Error('the dial is not plugged in')
        return this.opened(onData, onClosed)
      },
      inUse: async () => false,
      canUseUsb: () => true,
      reset: async () => false,
    }
    // The firmware's refresh task, which applies a list a moment after it ends.
    setInterval(() => {
      this.carousel.refresh()
      this.face()
    }, CAROUSEL_REFRESH_MS)
  }

  send(message: DialMessage): void {
    if (!this.link?.open) return
    this.sent.push({ at: this.now(), message })
    this.link.onData(Buffer.from(encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify(message), 'utf8'))))
  }

  /** Every write is answered within the write itself: none is ever in flight. */
  pending(): number {
    return 0
  }

  /** A tap on the agent's tile. */
  tap(agentId: string): void {
    this.send({ t: 'agent.open', agentId })
  }

  /** A turn of the dial to the agent's tile: the face moves there at once, and the daemon is told. */
  swipe(agentId: string): void {
    this.carousel.heard({ t: 'focus', agentId })
    this.face()
    this.send({ t: 'focus', agentId })
  }

  /** Three lines toward older ones on the face's row, as dialVscode.e2e.ts strokes: the finger down, three moves of 8,
   *  and lifted. */
  stroke(): void {
    this.send({ t: 'scroll', phase: 'down', dy: 0, v: 0 })
    for (let move = 0; move < 3; move++) this.send({ t: 'scroll', phase: 'move', dy: 8, v: 0 })
    this.send({ t: 'scroll', phase: 'up', dy: 0, v: 0 })
  }

  /** What the microphone heard, spoken to the agent on the face. */
  voice(pcm: Buffer[]): void {
    const agentId = this.carousel.tiles[this.carousel.active]
    const row = agentId === undefined ? undefined : this.rows.get(agentId)
    // ui_habitat.c: a touch on an agent whose row takes no voice records nothing; the face says where to go instead.
    if (row?.caps !== undefined && !row.caps.includes('v')) return this.say(`See it in ${hostDisplayName(row.host ?? '')}`)
    const uploadId = `eval-voice-${++this.uploads}`
    this.send({ t: 'voice.begin', ...(agentId ? { agentId } : {}), uploadId, sr: VOICE_RATE, lang: 'en' })
    for (const chunk of pcm) if (this.link?.open) this.link.onData(Buffer.from(encodeCableFrame(CableType.Pcm, chunk)))
    this.send({ t: 'voice.end', uploadId })
  }

  /** A tap on an app in APPS (ui_habitat.c `app_pick`). */
  pick(app: string): void {
    this.send({ t: 'app.pick', app })
    this.carousel.picked(app)
  }

  /** The round dial has no Home: a scenario that goes there is the Pro's alone. */
  home(): void {
    throw new Error('the round dial has no Home')
  }

  lose(t: string, count: number): void {
    this.losses.lose(t, count)
  }

  unlost(): string[] {
    return this.losses.unlost()
  }

  /** The cable pulled: the dial, powered by it, goes dark and forgets its tiles, its page and a pick not landed yet; the
   *  port closes under the daemon, and discovery finds no dial. */
  unplug(): void {
    this.plugged = false
    this.carousel = new DialCarousel()
    this.page = ''
    this.hint = ''
    this.face()
    const link = this.link
    if (!link?.open) return
    link.open = false
    this.welcomed = false
    link.onClosed('the dial was unplugged')
  }

  /** Plugged in: the fleet's next scan finds it and opens its port. */
  replug(): void {
    this.plugged = true
  }

  /** Nothing to end: the dial is all in this process, and its refresh is a fake clock's timer, dropped with that clock. */
  async close(): Promise<void> {}

  private opened(onData: Link['onData'], onClosed: Link['onClosed']): CablePort {
    const link: Link = { onData, onClosed, open: true }
    this.link = link
    this.welcomed = false
    const decoder = new CableDecoder()
    // On a timer, as the firmware's greeting comes after the port opened, never inside the open.
    setTimeout(() => this.greet(link), 0)
    const dial = this
    return {
      path: PORT_PATH,
      get isOpen() { return link.open },
      async write(bytes) {
        decoder.feed(Buffer.from(bytes), (frame) => {
          if (frame.type !== CableType.Json) return
          const message = JSON.parse(Buffer.from(frame.payload).toString('utf8')) as DialMessage
          if (!dial.losses.drops(message)) dial.heard(message)
        })
      },
      async close(why = 'closed') {
        if (!link.open) return
        link.open = false
        // A serial link says its own close.
        link.onClosed(why)
      },
    }
  }

  private greet(link: Link): void {
    if (!link.open || this.link !== link) return
    this.send(HELLO)
    setTimeout(() => this.greet(link), this.welcomed ? GREET_WELCOMED_MS : GREET_ALONE_MS)
  }

  private heard(message: DialMessage): void {
    this.frames.push({ at: this.now(), message })
    // A link's first welcome is the session coming up: the dial asks for both lists (`session_up`), as a rebooted dial
    // greets as a keepalive does and is pushed nothing. After the write that carried it, as over the wire.
    if (message.t === 'welcome' && !this.welcomed) {
      queueMicrotask(() => {
        this.send({ t: 'machines.list' })
        this.send({ t: 'agents.list' })
      })
    }
    if (message.t === 'welcome') this.welcomed = true
    if (message.t === 'apps') this.page = typeof message.shown === 'string' ? message.shown : ''
    if (message.t === 'agent' && typeof message.id === 'string') {
      this.rows.set(message.id, { ...(typeof message.caps === 'string' ? { caps: message.caps } : {}),
        ...(typeof message.host === 'string' ? { host: message.host } : {}) })
    }
    this.carousel.heard(message)
    this.face()
    // A dial that stops answering for 20 s is taken as unplugged (cableSession.ts SILENCE_MS). After the write that
    // carried the ping, as the firmware's answer comes back over the wire.
    if (message.t === 'ping') queueMicrotask(() => this.send({ t: 'pong' }))
  }

  /** The hint under the face for 2 s, as the firmware shows it. */
  private say(hint: string): void {
    this.hint = hint
    this.face()
    clearTimeout(this.hintEnds)
    this.hintEnds = setTimeout(() => {
      this.hint = ''
      this.face()
    }, HINT_MS)
  }

  /** The face, recorded when it changed; a refusal changes it, so a face check sees each one. */
  private face(): void {
    const { tiles, active, refused } = this.carousel
    const shown = { page: this.page, tiles: [...tiles], active: tiles[active] ?? null, refused, ...(this.hint ? { hint: this.hint } : {}) }
    const last = this.faces.at(-1)
    if (last && last.page === shown.page && last.active === shown.active && last.refused === shown.refused
      && last.hint === shown.hint && last.tiles.join('\n') === shown.tiles.join('\n')) return
    this.faces.push({ at: this.now(), ...shown })
  }
}
