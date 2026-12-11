// A Harness Eye for the specs: the firmware's side of the cable (#5153), driven by the test. It answers what the
// firmware answers on its own (a `ping` with `pong`, a `welcome` with `eye.state`) and says everything else only when
// told, so a spec decides every hello, touch and frame. As the firmware, it fails an `eye.look` while off or while
// another look runs, off mid-look fails the running one, and an `eye.close` for the running ask ends it with no answer
// (#5153); the image, sound or other fail is the spec's. Its answers come a microtask later, as bytes off a real wire
// would, so the host is never re-entered from inside its own write.
import { createHash, randomInt } from 'node:crypto'
import { CABLE_MAX_PAYLOAD, CableDecoder, CableType, encodeCableFrame } from '../cable/cableFrame.js'
import type { CablePort } from '../cable/cableSession.js'
import type { EyeFailWhy } from '../cable/eye/eyeWire.js'
import type { DialPort } from '../cable/serial.js'

type EyeState = { lens: 'clear' | 'covered' | 'unknown'; aimed: boolean; on: boolean }

/** A random 32-bit id, as the firmware draws once per boot; never the one before. */
function newBoot(before?: number): number {
  let boot: number
  do boot = randomInt(2 ** 32)
  while (boot === before)
  return boot
}

export class FakeEye {
  /** Every JSON frame the host sent. */
  readonly received: Record<string, unknown>[] = []
  /** Answers no ping while true. */
  silent = false
  private openCount = 0
  private boot = newBoot()
  private eyeState: EyeState = { lens: 'clear', aimed: true, on: true }
  private emit: ((bytes: Uint8Array) => void) | null = null
  private decoder = new CableDecoder()
  private closeEnd: (() => void) | null = null
  /** The ask of the look that has had no image, sound or fail yet. */
  private running: string | undefined

  /** How many times its port was opened. */
  get opened(): number {
    return this.openCount
  }

  /** The fleet-shaped opener (OpenEyePort) whose port is this fake, in memory. */
  async open(port: DialPort, onData: (chunk: Buffer) => void, onClosed: (why: string) => void): Promise<CablePort> {
    let isOpen = true
    const end = (why: string) => {
      if (!isOpen) return
      isOpen = false
      if (this.closeEnd === close) { this.emit = null; this.closeEnd = null }
      onClosed(why)
    }
    const close = () => end('unplugged')
    this.begin((bytes) => onData(Buffer.from(bytes)))
    this.closeEnd = close
    return {
      path: port.path,
      get isOpen() { return isOpen },
      write: async (bytes) => { if (isOpen) this.hear(bytes) },
      close: async (why = 'closed') => end(why),
    }
  }

  /** On a duplex byte stream instead (the e2e's pty). */
  attach(write: (bytes: Uint8Array) => void): { feed(bytes: Uint8Array): void } {
    this.begin(write)
    return { feed: (bytes) => this.hear(bytes) }
  }

  /** 'eye' by default, with this open's `boot` (a new random one each time its port opens, as an open reboots the
   *  ESP32-S3); `boot` overrides it. Once welcomed it sends `eye.state` at once, as the firmware does. */
  hello(product = 'eye', boot = this.boot): void {
    this.json({ t: 'hello', product, fw: '0.1.0', proto: 1, caps: ['look', 'listen', 'show'], boot })
  }

  /** begin, Img slices of at most 8 KiB, end. */
  image(ask: string, jpeg: Buffer, options: { sha256?: string; bytes?: number } = {}): void {
    this.json({ t: 'eye.frame.begin', ask, bytes: options.bytes ?? jpeg.length, sha256: options.sha256 ?? sha256(jpeg), w: 640, h: 480, mime: 'image/jpeg' })
    this.slices(CableType.Img, jpeg)
    this.ended(ask)
    this.json({ t: 'eye.frame.end', ask })
  }

  sound(ask: string, pcm: Buffer, options: { sha256?: string } = {}): void {
    this.json({ t: 'eye.sound.begin', ask, bytes: pcm.length, rate: 16000, bits: 16, ch: 1 })
    this.slices(CableType.Pcm, pcm)
    this.ended(ask)
    this.json({ t: 'eye.sound.end', ask, sha256: options.sha256 ?? sha256(pcm) })
  }

  fail(ask: string, why: EyeFailWhy): void {
    this.ended(ask)
    this.json({ t: 'eye.fail', ask, why })
  }

  state(state: EyeState): void {
    this.eyeState = { ...state }
    this.json({ t: 'eye.state', ...this.eyeState })
    if (!state.on && this.running) this.fail(this.running, 'off')
  }

  /** A new boot without a new open: its next hello carries it. */
  restart(): void {
    this.boot = newBoot(this.boot)
  }

  /** Closes its end. */
  unplug(): void {
    this.closeEnd?.()
  }

  /** The `ask` of the last eye.look it received. */
  lastAsk(): string | undefined {
    for (let i = this.received.length - 1; i >= 0; i--) {
      const m = this.received[i]
      if (m.t === 'eye.look' && typeof m.ask === 'string') return m.ask
    }
    return undefined
  }

  /** Each open (or attach) reboots it: a new boot and a fresh reader. */
  private begin(emit: (bytes: Uint8Array) => void): void {
    this.openCount++
    this.boot = newBoot(this.boot)
    this.decoder = new CableDecoder()
    this.emit = emit
    this.running = undefined
  }

  private hear(bytes: Uint8Array): void {
    this.decoder.feed(bytes, (frame) => {
      if (frame.type !== CableType.Json) return
      const message = JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Record<string, unknown>
      this.received.push(message)
      if (message.t === 'ping' && !this.silent) queueMicrotask(() => this.json({ t: 'pong' }))
      if (message.t === 'welcome') {
        this.running = undefined // a new welcome stops any look
        queueMicrotask(() => this.json({ t: 'eye.state', ...this.eyeState }))
      }
      if (message.t === 'eye.look' && typeof message.ask === 'string') this.look(message.ask)
      if (message.t === 'eye.close' && typeof message.ask === 'string') this.ended(message.ask)
    })
  }

  private look(ask: string): void {
    const why = !this.eyeState.on ? 'off' : this.running ? 'busy' : undefined
    if (why) queueMicrotask(() => this.json({ t: 'eye.fail', ask, why }))
    else this.running = ask
  }

  /** Before the end goes out: a host that answers it at once with the next look is not told busy. */
  private ended(ask: string): void {
    if (this.running === ask) this.running = undefined
  }

  private json(message: Record<string, unknown>): void {
    this.emit?.(encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify(message), 'utf8')))
  }

  private slices(type: number, bytes: Buffer): void {
    for (let at = 0; at < bytes.length; at += CABLE_MAX_PAYLOAD) {
      this.emit?.(encodeCableFrame(type, bytes.subarray(at, at + CABLE_MAX_PAYLOAD)))
    }
  }
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}
