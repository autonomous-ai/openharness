/**
 * The fake Eye (src/testing/fakeEye.ts) for a daemon under test, on a pseudo-terminal (ptyBridge.py), as fakeDial.ts puts a
 * dial on one: the logic the specs attach in memory, here behind a port the devices process opens. The daemon finds it
 * through `HARNESSD_TEST_DIAL_PORT`'s list, as a row with `eye: true` (cable/cableFleet.ts `testDialDiscovery`): the one
 * thing that differs from the Watcher on USB.
 *
 * It greets as the firmware does (#5153): every 2 s until it is welcomed, then every 15 s with the same boot, and every
 * 2 s again once the host has said nothing for 15 s. The devices open the port on their own scan, and a hello sent before
 * then lands on nobody. A pty tells it nothing of the port's opens, so a devices process started again hears the boot the
 * last one welcomed; it welcomes any boot while it has greeted none, and that welcome stops whatever look the fake ran,
 * as the reopen's reboot does on the real Eye.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CABLE_MAX_PAYLOAD, CableType, encodeCableFrame } from '../../src/cable/cableFrame.js'
import { FakeEye } from '../../src/testing/fakeEye.js'

const here = dirname(fileURLToPath(import.meta.url))
const GREET_MS = 2_000
const GREET_WELCOMED_MS = 15_000
/** The host's silence after which the Eye greets as one not welcomed. */
const WELCOME_LAPSE_MS = 15_000

export class PtyEye extends FakeEye {
  private bridge: ChildProcess | null = null
  private cadence: ReturnType<typeof setInterval> | null = null
  /** When the host last said anything, and whether it has welcomed the Eye since it last went quiet. */
  private heardAt = 0
  private welcomed = false

  /** Opens the pseudo-terminal and greets on it: its path, for the daemon's list. */
  async start(): Promise<string> {
    const bridge = spawn('python3', [join(here, 'ptyBridge.py')], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.bridge = bridge
    const path = await new Promise<string>((resolve, reject) => {
      let said = ''
      const timer = setTimeout(() => reject(new Error(`the pseudo-terminal did not open: ${said}`)), 10_000)
      bridge.stderr!.on('data', (chunk: Buffer) => {
        said += chunk.toString('utf8')
        const line = said.split('\n')[0]
        if (said.includes('\n') && line.startsWith('/dev/')) { clearTimeout(timer); resolve(line) }
      })
      bridge.once('exit', (code) => { clearTimeout(timer); reject(new Error(`the pseudo-terminal bridge exited (${code}): ${said}`)) })
    })
    const cable = this.attach((bytes) => this.write(bytes))
    bridge.stdout!.on('data', (chunk: Buffer) => {
      const from = this.received.length
      cable.feed(chunk)
      if (this.received.length === from) return
      this.heardAt = Date.now()
      if (this.received.slice(from).some((m) => m.t === 'welcome')) this.welcomed = true
    })
    this.greet()
    return path
  }

  /** The first [bytes] of [jpeg] as [ask]'s image: its begin and those Img slices, and no end, as an Eye still sending. */
  imageStart(ask: string, jpeg: Buffer, bytes: number): void {
    this.frame(CableType.Json, Buffer.from(JSON.stringify({ t: 'eye.frame.begin', ask, bytes: jpeg.length,
      sha256: createHash('sha256').update(jpeg).digest('hex'), w: 640, h: 480, mime: 'image/jpeg' })))
    this.imageSlices(jpeg.subarray(0, bytes))
  }

  /** The rest of an image imageStart began, from [bytes] on, then its end. */
  imageEnd(ask: string, jpeg: Buffer, bytes: number): void {
    this.imageSlices(jpeg.subarray(bytes))
    this.frame(CableType.Json, Buffer.from(JSON.stringify({ t: 'eye.frame.end', ask })))
  }

  async close(): Promise<void> {
    if (this.cadence) clearInterval(this.cadence)
    this.cadence = null
    const bridge = this.bridge
    if (!bridge || bridge.exitCode !== null) return
    const exited = new Promise<void>((done) => bridge.once('exit', () => done()))
    bridge.stdin!.end()
    const timer = setTimeout(() => bridge.kill('SIGKILL'), 3_000)
    await exited
    clearTimeout(timer)
  }

  private greet(): void {
    let greetedAt = 0
    const tick = (): void => {
      if (this.welcomed && Date.now() - this.heardAt > WELCOME_LAPSE_MS) this.welcomed = false
      if (Date.now() - greetedAt < (this.welcomed ? GREET_WELCOMED_MS : GREET_MS)) return
      greetedAt = Date.now()
      this.hello()
    }
    this.cadence = setInterval(tick, 500)
    tick()
  }

  private imageSlices(bytes: Buffer): void {
    for (let at = 0; at < bytes.length; at += CABLE_MAX_PAYLOAD) this.frame(CableType.Img, bytes.subarray(at, at + CABLE_MAX_PAYLOAD))
  }

  private frame(type: number, payload: Uint8Array): void {
    this.write(encodeCableFrame(type, payload))
  }

  /** A frame heard while close() lets the bridge go is still answered (a ping's pong); its ended input takes nothing. */
  private write(bytes: Uint8Array): void {
    if (this.bridge?.stdin!.writable) this.bridge.stdin!.write(bytes)
  }
}
