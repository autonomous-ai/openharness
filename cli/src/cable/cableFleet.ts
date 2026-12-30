// One protocol session per USB dial, sharing the desktop's event source.
// Voice buffers, decoding, firmware transfers and disconnects remain per dial.
import { AsyncLocalStorage } from 'node:async_hooks'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resetBoard } from './boardReset.js'
import { DialVerdicts } from './dialPortVerdicts.js'
import type { P4Board } from './fwPush.js'
import {
  EYE_BAUD, EYE_INTERFACE, EYE_PRODUCT_ID, EYE_VENDOR_ID, findDialPorts, isEyePort, portInUse, SerialLink, serialPortName,
  watchDialArrivals, type DialPort,
} from './serial.js'
import { isUsbConsoleUser } from './usbConsoleUser.js'
import { errorKind } from '../lib/log.js'
import { GENUINE_SLEEP_MS } from '../lib/wsLiveness.js'
import { askLine, glassLine, type AskKind, type CableSession, type CableHost, type CablePort, type DialStatus, type PortOpener } from './cableSession.js'
import type { DialLog } from './dialLog.js'

type Surface = Pick<CableSession, keyof CableSession>
type SessionConstructor = new (host: CableHost, log: DialLog, open: PortOpener) => Surface
type Entry = { port: DialPort; session: Surface; attached: boolean; status: DialStatus; faults: number[] }
type OpenPort = (path: string, onData: (chunk: Buffer) => void, onClosed: (why: string) => void, options?: { baud?: number }) => Promise<CablePort>
export type OpenEyePort = (port: DialPort, onData: (chunk: Buffer) => void, onClosed: (why: string) => void) => Promise<CablePort | null>
export interface EyeDock {
  /** Each scan: the Eye ports this account may use now, in discovery order; [] when USB passes to another account or
   *  the fleet stops. `open` opens one at EYE_BAUD, or null: the fleet stopped, USB is not this account's, or another
   *  program holds the port (portInUse). */
  seen(ports: DialPort[], open: OpenEyePort): void
  /** The link found this port not to be an Eye, by its memory or the store. */
  judged(port: DialPort): boolean
  /** Ends the link's own verdict on this port: a program held it and let go, a flash. */
  forget(port: DialPort): void
}
/** A known Harness Pro or Max that has been silent since its port opened: being reset, reset and looked at again, or the
 *  person told. `board` is what it last greeted as, for its row. */
type Unanswered = { port: DialPort; stage: 'resetting' | 'reset' | 'told'; board: P4Board }
export interface CableFleetOptions {
  discover?: () => Promise<DialPort[]>
  open?: OpenPort
  /** Optional local selection. An empty list discovers all matching dials. */
  serials?: string[]
  intervalMs?: number
  /** Which boards have already been found not to be dials. In memory only unless it has a file. */
  verdicts?: DialVerdicts
  /** Does another process have this tty open? A port somebody else is using is not looked at. */
  inUse?: (path: string) => Promise<boolean>
  /** Only the account at the screen may automatically own physical USB (macOS: the console user; Windows: the console session).
   *  `dialHere`: a dial was on USB at the last look, or is being opened; Linux reads whose screen it is only then. */
  canUseUsb?: (dialHere: boolean) => boolean
  /** How often a board ruled out is checked for another program working on it. */
  watchEveryMs?: number
  /** `HARNESSD_TEST_FAULTS`: `dial.<serial>` makes every call that dial's session makes into the desk throw,
   *  for the end-to-end suite's proof that one dial failing costs the others nothing. */
  faults?: ReadonlySet<string>
  /** The first wait before a dropped dial's port is looked at again (tests shorten it). */
  dropBackoffMs?: number
  /** Reset a board over its cable; false when it cannot be done here (boardReset.ts). */
  reset?: (path: string) => Promise<boolean>
  /** Subscribe to the OS's device arrivals; returns the unsubscribe, or undefined where the OS gives none (serial.ts watchDialArrivals). */
  arrivals?: (signal: () => void) => (() => void) | undefined
  /** Where the Eye's ports go (cable/eye/). The Eye is not a dial: a dial session's hello and frames would be its noise. */
  eye?: EyeDock
}

/** Faults within a minute that drop one dial; a hostile stream drops it at once. */
const FAULTS_TO_DROP = 5
/** How long a dropped dial's port is left alone before it is looked at again: from here, doubling to the
 *  most, and back to here once it has stayed up for `DROP_FORGIVEN_MS`. */
const DROP_BACKOFF_MS = 5_000
const DROP_BACKOFF_MAX_MS = 60_000
const DROP_FORGIVEN_MS = 300_000
/** An arrival is scanned for this long after the OS's last signal: one plug raises several, and udev sets a node's access just after it appears. */
const ARRIVAL_SETTLE_MS = 250
/** Dials whose place is kept while they are away; past it the one away longest is forgotten. */
const KEPT_FOCUS_MAX = 16
/** Shown on a silent Harness Pro's or Max's row once a reset has not brought it back: short, the card gives it about two lines. */
const UNANSWERED_NOTICE = 'Not answering — unplug and replug'
/** A Harness Pro's or Max's greeting as the daemon writes it into that device's dial log (cableSession.ts, dialLog.ts). */
const P4_GREETING = /\] dial \S+ (?:back )?on fw \S+ .*\bboard (pro|max)\b/g

/** The folder of one device's dial logs, under the logs directory. */
const logFolder = (id: string) => `usb-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`

/** The board of the newest P4 greeting in a device's dial logs: a board reflashed between Pro and Max keeps its USB
 *  serial, so its folder can hold both, and the last one it greeted as is what it is now. */
// ponytail: reads each kept day (at most 7 x 20 MB), newest first, once per board per process; a greeting index if that ever shows up.
function greetedAsP4(folder: string): P4Board | null {
  try {
    const days = readdirSync(folder).filter(name => /^dial-\d{8}\.log$/.test(name)).sort().reverse()
    for (const day of days) {
      const newest = [...readFileSync(join(folder, day), 'utf8').matchAll(P4_GREETING)].at(-1)
      if (newest) return newest[1] as P4Board
    }
  } catch { /* logs that cannot be read say nothing about the board */ }
  return null
}

/**
 * Discovery for the end-to-end suite's dials, pseudo-terminals (e2e/harness/fakeDial.ts) named by
 * `HARNESSD_TEST_DIAL_PORT`: they are not on the USB bus that discovery reads, and they are the only ports
 * then looked at. A path is one dial; a `.json` file lists several, `[{ path, serial }]`, read at every scan,
 * so a test can plug and unplug them; a row with `eye: true` is the fake Eye's port. Nothing otherwise: a real daemon
 * finds its dials on USB.
 */
export function testDialDiscovery(path: string | undefined, read: (file: string) => string = (file) => readFileSync(file, 'utf8')): Pick<CableFleetOptions, 'discover'> {
  if (!path) return {}
  const dial = (at: string, serialNumber: string): DialPort => ({ path: at, vendorId: 0x303a, productId: 0x1001, serialNumber })
  if (!path.endsWith('.json')) return { discover: async () => [dial(path, 'E2E-DIAL')] }
  return {
    discover: async () => {
      let listed: unknown
      try { listed = JSON.parse(read(path)) } catch { return [] }
      return (Array.isArray(listed) ? listed : [])
        .filter((row): row is { path: string; serial: string; eye?: unknown } => typeof row?.path === 'string' && typeof row?.serial === 'string')
        .map((row) => row.eye === true
          ? { path: row.path, vendorId: EYE_VENDOR_ID, productId: EYE_PRODUCT_ID, serialNumber: row.serial, iface: EYE_INTERFACE }
          : dial(row.path, row.serial))
    },
  }
}

export class CableFleet {
  private entries = new Map<string, Entry>()
  private readonly handling = new AsyncLocalStorage<string>()
  private timer?: ReturnType<typeof setInterval>
  private scanTask?: Promise<void>
  /** When this process was last known to run (awake). */
  private awakeAt = 0
  private stopped = true
  private readonly arrivals?: CableFleetOptions['arrivals']
  private unwatchArrivals?: () => void
  private arrivalTimer?: ReturnType<typeof setTimeout>
  /** An arrival came in during a scan, which may have looked before the device was there: one more scan follows it. */
  private scanAgain = false
  private readonly discover: () => Promise<DialPort[]>
  private readonly open: OpenPort
  private readonly serials: Set<string>
  private readonly verdicts: DialVerdicts
  private readonly inUse: (path: string) => Promise<boolean>
  private readonly canUseUsb: (dialHere: boolean) => boolean
  private waitingForConsole = false
  /** Did the last look at USB find a port? */
  private dialSeen = false
  /** Ports already reported as in use, so the log says it once rather than every scan. */
  private readonly heldNotes = new Set<string>()
  /** For each board ruled out: when it was last checked for another program's use, and whether it was in use. */
  private readonly watched = new Map<string, { at: number; wasBusy: boolean }>()
  private readonly watchEveryMs: number
  /** Dials dropped for their faults, by id: when their port is looked at again, and the wait after that. */
  private readonly dropped = new Map<string, { until: number; backoffMs: number; at: number }>()
  private readonly reset: (path: string) => Promise<boolean>
  /** Known Harness Pros and Maxes silent since their port opened, by id, for as long as that USB attachment lasts. */
  private readonly unanswered = new Map<string, Unanswered>()
  /** The P4 board a board's own dial logs show it last greeting as, if any, read once per board. */
  private readonly p4InLogs = new Map<string, P4Board | null>()
  /** The agent each dial away was on, by id, handed to its next session so the dial comes back there (keepFocus). */
  private readonly keptFocus = new Map<string, string>()
  /** What the host's attach started for the first dial, which every dial attached beside it waits for too: two dials back
   *  from one hub greet a moment apart, and the second's list lacked those rows until a tick's push. */
  private attachReads: void | Promise<void> = undefined
  /** The glass's last state sent to the dials. A glass dial whose session starts is sent it again (the session's
   *  replayGlass): a reboot lit its glass, and a link lost and back may have missed a lock or an unlock. Held in memory
   *  only: a devices process that restarts starts with none, and the Desktop and Harness Device each tell it again. */
  private glass?: 'wake' | 'sleep'

  constructor(private readonly Session: SessionConstructor, private readonly host: CableHost,
              private readonly logs: string, private readonly Log: typeof DialLog,
              private readonly options: CableFleetOptions = {}) {
    this.discover = options.discover ?? findDialPorts
    this.open = options.open ?? SerialLink.open
    this.serials = new Set((options.serials ?? []).map(s => s.toUpperCase()))
    this.verdicts = options.verdicts ?? new DialVerdicts()
    this.inUse = options.inUse ?? portInUse
    this.canUseUsb = options.canUseUsb ?? ((dialHere) => isUsbConsoleUser({ dialHere }))
    this.watchEveryMs = options.watchEveryMs ?? 8_000
    this.reset = options.reset ?? resetBoard
    // A discovery given in (the end-to-end suite's pseudo-terminals, tests) is not the OS's USB, so the OS's arrivals mean nothing to it.
    this.arrivals = options.arrivals ?? (options.discover ? undefined : (signal) => watchDialArrivals(signal, (line) => this.host.log(line)))
  }

  get isConnected(): boolean { return [...this.entries.values()].some(e => e.session.isConnected) }

  /** Is any connected dial asking for `turn.stats`? */
  wantsStats(): boolean { return [...this.entries.values()].some(e => e.session.wantsStats) }

  /** Is any connected dial showing one app's ring? */
  wantsApps(): boolean { return [...this.entries.values()].some(e => e.session.wantsApps) }

  /** Does any connected dial hold the Needs you rows? */
  wantsNeeds(): boolean { return [...this.entries.values()].some(e => e.session.wantsNeeds) }

  /** Does any connected dial ring a question by its frame, as one that holds no Needs you rows does? */
  ringsByFrame(): boolean { return [...this.entries.values()].some(e => e.session.isConnected && !e.session.wantsNeeds) }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.awakeAt = Date.now()
    this.timer = setInterval(() => {
      this.awake()
      void this.scan()
    }, this.options.intervalMs ?? 2000)
    try {
      this.unwatchArrivals = this.arrivals?.(() => this.arrived())
    } catch (error) {
      this.host.log(`cable: device arrivals cannot be watched (${errorKind(error)}) — a new dial is found by the next scan`)
    }
    void this.scan()
  }

  /** A scan late by more than a loaded computer makes one is the computer's sleep. By the wall clock: Linux's monotonic one stands
   *  still in a sleep. */
  private awake(): void {
    const from = this.awakeAt
    this.awakeAt = Date.now()
    if (this.awakeAt - from - (this.options.intervalMs ?? 2000) >= GENUINE_SLEEP_MS) this.host.onSlept?.(from, this.awakeAt)
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.timer)
    this.timer = undefined
    clearTimeout(this.arrivalTimer)
    this.unwatchArrivals?.()
    this.unwatchArrivals = undefined
    await this.scanTask
    await Promise.allSettled([...this.entries.values()].map(e => e.session.stop()))
    this.entries.clear()
    this.options.eye?.seen([], this.openEye)
  }

  /** The eye dock's opener: a dial session's checks, around the opening and after it, at the Eye's rate. */
  private readonly openEye: OpenEyePort = async (port, onData, onClosed) => {
    if (this.stopped || !this.canUseUsb(true)) return null
    const held = () => {
      // Fixed words: the Eye's macOS callout name carries its USB serial number.
      if (!this.heldNotes.has(port.path)) this.host.log('[eye] link · port held by another program')
      this.heldNotes.add(port.path)
      return null
    }
    // Somebody's flash or monitor, as for a dial: two readers on one tty interleave bytes. Not asked on Windows: there
    // the probe is harness-serial opening the port, each open reboots the Eye, and a COM port is exclusive, so the
    // open itself fails with EBUSY while another program holds it.
    if (process.platform !== 'win32' && await this.inUse(port.path)) return held()
    let opened: CablePort
    try {
      opened = await this.open(port.path, onData, onClosed, { baud: EYE_BAUD })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EBUSY') return held()
      throw error
    }
    this.heldNotes.delete(port.path)
    if (this.stopped || !this.canUseUsb(true)) {
      await opened.close('USB ownership changed while opening')
      return null
    }
    return opened
  }

  private arrived(): void {
    clearTimeout(this.arrivalTimer)
    this.arrivalTimer = setTimeout(() => {
      if (this.scanTask) this.scanAgain = true
      else void this.scan()
    }, ARRIVAL_SETTLE_MS)
  }

  private scan(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.scanTask) return this.scanTask
    this.scanTask = this.reconcile().catch(error => {
      this.host.log(`cable: USB discovery failed: ${errorKind(error)}`)
    }).finally(() => {
      this.scanTask = undefined
      if (!this.scanAgain) return
      this.scanAgain = false
      void this.scan()
    })
    return this.scanTask
  }

  /**
   * Has a program had this ruled-out board open and let go since it was ruled out?
   *
   * That is how a board becomes a dial: someone flashes it, with esptool or `idf.py`, and neither a
   * reset nor a reflash changes what USB says about it, so the flash itself is the only sign there is.
   * When the port goes from held to free the verdict is forgotten and the board is looked at once more.
   * Checked every few seconds, not every scan: `lsof` is a process, and the answer changes slowly.
   */
  private async workedOn(port: DialPort,
                         said = `cable: ${serialPortName(port.path)} was in use and is free again — looking at it once more`): Promise<boolean> {
    const key = (port.serialNumber ?? port.path).toUpperCase()
    const watch = this.watched.get(key) ?? { at: 0, wasBusy: false }
    this.watched.set(key, watch)
    if (Date.now() - watch.at < this.watchEveryMs) return false
    watch.at = Date.now()
    if (await this.inUse(port.path)) { watch.wasBusy = true; return false }
    if (!watch.wasBusy) return false
    watch.wasBusy = false
    this.verdicts.clear(port)
    this.host.log(said)
    return true
  }

  private async reconcile(): Promise<void> {
    if (!this.canUseUsb(this.dialSeen)) {
      if (!this.waitingForConsole) this.host.log('cable: USB belongs to the account at this computer\'s screen — releasing this connection')
      this.waitingForConsole = true
      await Promise.allSettled([...this.entries.values()].map(entry => entry.session.stop()))
      for (const [id, entry] of this.entries) this.keepFocus(id, entry.session)
      // A silent Pro's or Max's notice is this account's to see, and its board no longer ours to reset.
      if (this.entries.size || this.unanswered.size) { this.entries.clear(); this.unanswered.clear(); this.publish() }
      this.options.eye?.seen([], this.openEye)
      return
    }
    this.waitingForConsole = false
    const found = await this.discover()
    if (this.stopped) return
    // The CH342's MI_02 is the Eye's, for its dock alone. Its sibling channel, which shares its serial number, is no one's:
    // a dial session would open it and write a greeting into a chip that is not the Eye's ESP32.
    const eyes = found.filter(isEyePort)
    const ports = found.filter(port => port.vendorId !== EYE_VENDOR_ID || port.productId !== EYE_PRODUCT_ID)
    // An Eye counts: on Linux, whose screen it is is read only while something is on USB, and the dock must hear [] then.
    this.dialSeen = ports.length + eyes.length > 0
    // A board the Eye's link found not to be an Eye is looked at again once flashed, as a board not a dial is. Not on
    // Windows, as in openEye: there the probe opens the port, which resets the board. The link's memory too, not the
    // store alone: a marked Eye that stalls, or a bad hello, is judged there, and was never opened again until unplugged.
    if (process.platform !== 'win32') {
      for (const port of eyes) {
        if (!this.verdicts.isNotEye(port) && !this.options.eye?.judged(port)) continue
        // Fixed words: the Eye's macOS callout name carries its USB serial number. workedOn clears the stored verdict.
        if (await this.workedOn(port, '[eye] link · port was in use and is free again')) this.options.eye?.forget(port)
      }
    }
    const present = new Map<string, DialPort>()
    for (const port of ports) {
      const serial = port.serialNumber?.toUpperCase()
      if (this.serials.size && (!serial || !this.serials.has(serial))) continue
      // Found not to be a dial already, and nobody seen working on it since: nothing to look at.
      if (this.verdicts.isForeign(port) && !this.knownP4(port) && !(await this.workedOn(port))) continue
      present.set(serial || port.path, port)
    }
    let removed = false
    for (const [id, entry] of this.entries) {
      if (present.get(id)?.path === entry.port.path) continue
      await entry.session.stop()
      this.entries.delete(id)
      this.keepFocus(id, entry.session)
      removed = true
    }
    // A silent Pro or Max is left alone for as long as its USB attachment lasts: unplugged, or plugged back in, it is
    // a new attachment and looked at afresh.
    for (const [id, held] of this.unanswered) {
      const now = present.get(id)
      if (now?.path === held.port.path && now.session === held.port.session) continue
      this.unanswered.delete(id)
      removed = true
    }
    // After the deletes, not inside them: a publish mid-loop would name a device this computer has
    // already stopped talking to.
    if (removed) this.publish()
    if (this.stopped) return
    for (const [id, port] of present) {
      if (this.entries.has(id)) continue
      // Being reset, or the person has been asked to replug it: not opened. Once reset, it is looked at again.
      if (this.unanswered.has(id) && this.unanswered.get(id)?.stage !== 'reset') continue
      // Dropped for its faults a moment ago: its port is left alone until its wait is over.
      if ((this.dropped.get(id)?.until ?? 0) > Date.now()) continue
      // A board somebody else has open is somebody's work in progress (a flash, a monitor, a console).
      // Two readers on one tty interleave bytes, so it is not opened, and looked at again next scan.
      if (await this.inUse(port.path)) {
        if (!this.heldNotes.has(port.path)) this.host.log(`cable: ${serialPortName(port.path)} is in use by another program — leaving it alone`)
        this.heldNotes.add(port.path)
        continue
      }
      this.heldNotes.delete(port.path)
      if (this.stopped) return
      const entry: Entry = { port, attached: false, status: { attached: false }, session: undefined!, faults: [] }
      const attached = (): void | Promise<void> => {
        this.verdicts.markDial(port, entry.status.board)
        this.unanswered.delete(id)
        if (entry.attached) return
        const sibling = [...this.entries.values()].find(e => e.attached)
        entry.attached = true
        // What the attach started, for the greeting to wait on (cableSession.ts awaitAttachReads).
        if (!sibling) return this.attachReads = this.host.onDialAttached?.()
        // The host asks again only as the first dial arrives, so this one is given what its sibling would be asked again.
        // Mid-greeting: the session only takes them in here, and asks each once as its greeting's push ends.
        const failed = (error: unknown) => this.host.log(`cable: ${serialPortName(port.path)} open questions: ${errorKind(error)} [usb ${id}]`)
        // One its sibling holds rang before the devices restarted: held here too, never asked.
        // Handed the words the agent asked, not the masked ones: this dial's inbox masks them again for its frames,
        // and its answer must go back in the asked words for the pane to match it.
        for (const open of sibling.session.owedQuestions()) (open.held
          ? entry.session.hold(open.agentId, open.id, open.original)
          : entry.session.question(open.agentId, open.id, open.original)).catch(failed)
        // Under way still when both came back together; long landed, it holds the greeting for nothing.
        return this.attachReads
      }
      const gone = () => {
        if (!entry.attached) return
        entry.attached = false
        // The session's own {attached:false} carried the mac and the last settings; keep them so the
        // pane can show this device's rows read-only instead of dropping it off the desk.
        entry.status = { ...entry.status, id, attached: false, fw: undefined, updating: undefined }
        if (![...this.entries.values()].some(e => e.attached)) this.host.onDialGone?.()
        this.publish()
      }
      // Bind ordinary host methods to the shared desktop. Only connection life
      // cycle and status are aggregated: losing one dial cannot tear down the
      // remaining dial's cloud lane, selection or active voice context.
      const host = new Proxy(this.host, {
        get: (target, key) => {
          if (key === 'onDialAttached') return attached
          if (key === 'onDialGone') return gone
          if (key === 'glassState') return () => this.glass
          // The dial can be back before the scan that a sleep made late.
          if (key === 'onDialHeard') this.awake()
          // Counts, untagged: the proxied log would name the dial by its chip's MAC.
          if (key === 'glassReplayed') return (state: 'wake' | 'sleep') => this.host.log(`cable: ${glassLine(state, 'greeted')}`)
          if (key === 'isKnownPro') return () => this.knownP4(port) === 'pro'
          if (key === 'asked') return (ask: AskKind | undefined, outcome: 'sent' | 'refused') => this.host.log(askLine(ask, outcome))
          if (key === 'onForeignPort') return (path: string, why: string) => {
            const board = why === 'silent' ? this.knownP4(port) : null
            if (board) return this.silentP4(id, entry, board)
            this.verdicts.markForeign(port)
            this.host.log(`cable: ${serialPortName(path)} is not a Harness dial (${why}) — leaving it alone until it is unplugged or reset [usb ${id}]`)
            // Off this call stack: the session is in the middle of deciding this, and stop() waits on it.
            setTimeout(() => {
              if (this.entries.get(id) !== entry) return
              this.entries.delete(id)
              void entry.session.stop()
            }, 0)
          }
          if (key === 'onDialStatus') return (status: DialStatus) => {
            entry.status = { ...status, id }
            this.publish()
          }
          if (key === 'log') return (line: string) => this.host.log(`${line} [usb ${id}]`)
          if (key === 'onFault') return (error: unknown, hostile?: boolean) => this.faulted(id, entry, error, hostile === true)
          const value = Reflect.get(target, key, target)
          if (typeof value !== 'function') return value
          if (this.options.faults?.has(`dial.${id}`)) return () => { throw new Error(`injected fault: dial.${id}`) }
          return (...args: unknown[]) => this.handling.run(id, () => Reflect.apply(value, target, args) as unknown)
        },
      })
      const opener: PortOpener = async (onData, onClosed) => {
        if (this.stopped || this.entries.get(id) !== entry || !this.canUseUsb(true)) return null
        const opened = await this.open(port.path, onData, onClosed)
        if (this.stopped || this.entries.get(id) !== entry || !this.canUseUsb(true)) {
          await opened.close('USB dial ownership changed while opening')
          return null
        }
        return opened
      }
      entry.session = new this.Session(host, new this.Log(join(this.logs, logFolder(id))), opener)
      const kept = this.keptFocus.get(id)
      if (kept) { entry.session.recordFocus(kept); this.keptFocus.delete(id) }
      this.entries.set(id, entry)
      entry.session.start()
    }
    // Once stopped, stop() tells the dock [] after this scan.
    if (!this.stopped) this.options.eye?.seen(eyes, this.openEye)
  }

  /**
   * The fleet has ended a dial's session: unplugged, its USB passed to another account, dropped for its faults, or a
   * silent Pro or Max taken for a reset. Its next session is a new one, which would land the dial on the ring's first agent
   * (a dial swiped to b and replugged came back on a), so the agent it was on is kept for that session, as a port
   * reopened under one session keeps it. A board written off as not a dial has no place to keep.
   */
  private keepFocus(id: string, session: Surface): void {
    const agentId = session.focusRecorded()
    if (!agentId) return
    this.keptFocus.set(id, agentId)
    if (this.keptFocus.size > KEPT_FOCUS_MAX) this.keptFocus.delete(this.keptFocus.keys().next().value!)
  }

  /**
   * Did this board greet as a Harness Pro or Max, and which? Its port record says so, or, for a board that last greeted
   * a daemon older than the record's board (a user's Pro, 20-26 Oct), its own dial log does; that is then recorded.
   * Nothing else is ever reset: every ESP32 shares one USB id, and its serial is only the chip's MAC.
   */
  private knownP4(port: DialPort): P4Board | null {
    const recorded = this.verdicts.isP4(port)
    if (recorded) return recorded
    const id = port.serialNumber?.toUpperCase() || port.path
    if (!this.p4InLogs.has(id)) this.p4InLogs.set(id, greetedAsP4(join(this.logs, logFolder(id))))
    const board = this.p4InLogs.get(id) ?? null
    if (board) this.verdicts.markDial(port, board)
    return board
  }

  /**
   * A known Harness Pro or Max silent since its port opened. Measured on a user's Pro started beside a booting Mac:
   * nothing came out at all, a reopen did not help and a replug did. So it is reset over the cable once and looked at
   * again by a fresh session; silent again, or where it cannot be reset, the person is asked to replug it, on its row,
   * and the port is left alone until they do. Never written off as foreign: a 6 h verdict is what stranded that Pro.
   * A Max is the Pro's chip and USB-Serial-JTAG, so it takes the same path.
   */
  private silentP4(id: string, entry: Entry, board: P4Board): void {
    const again = this.unanswered.get(id)?.stage === 'reset'
    const held: Unanswered = { port: entry.port, stage: again ? 'told' : 'resetting', board }
    const name = board === 'max' ? 'Harness Max' : 'Harness Pro'
    this.unanswered.set(id, held)
    // Off this call stack, as onForeignPort's own stop: the session is in the middle of deciding this.
    // Given up when the port has gone, the daemon is stopping or USB has passed to another account in the meantime:
    // the next look at the port starts over.
    // A second round's notice may already be on screen (a stopping session publishes), so withdrawing it is said too.
    const forget = () => {
      if (this.unanswered.get(id) !== held) return
      this.unanswered.delete(id)
      if (held.stage === 'told') this.publish()
    }
    setTimeout(() => void (async () => {
      if (this.entries.get(id) !== entry) return forget()
      this.entries.delete(id)
      this.keepFocus(id, entry.session)
      await entry.session.stop()
      if (this.unanswered.get(id) !== held) return
      if (this.stopped || !this.canUseUsb(true)) return forget()
      // Only a USB serial says which board this is; a port without one is told, never reset.
      if (!again && entry.port.serialNumber && await this.reset(entry.port.path)) {
        this.host.log(`cable: ${name} on ${serialPortName(entry.port.path)} is silent — reset it over the cable, looking again [usb ${id}]`)
        if (this.unanswered.get(id) === held) held.stage = 'reset'
        return
      }
      this.host.log(`cable: ${name} on ${serialPortName(entry.port.path)} is still silent${again ? ' after a reset' : ' and cannot be reset here'} — asking for a replug [usb ${id}]`)
      if (this.unanswered.get(id) !== held) return
      held.stage = 'told'
      this.publish()
    })(), 0)
  }

  /**
   * One dial's session failed, or its far end is flooding the port. The dial alone is dropped — its
   * session stopped and its port let go — once it has failed five times in a minute, or at once for a
   * flood, and its port is looked at again after a wait that doubles while it keeps failing. Every other
   * dial goes on: a fault in one device is that device's, and the process they share must not end for it.
   */
  private faulted(id: string, entry: Entry, error: unknown, hostile: boolean): void {
    const now = Date.now()
    entry.faults = [...entry.faults.filter((at) => now - at < 60_000), now]
    if (!hostile && entry.faults.length < FAULTS_TO_DROP) return
    if (this.entries.get(id) !== entry) return
    const last = this.dropped.get(id)
    const first = this.options.dropBackoffMs ?? DROP_BACKOFF_MS
    const backoffMs = !last || now - last.at > DROP_FORGIVEN_MS ? first : Math.min(last.backoffMs * 2, DROP_BACKOFF_MAX_MS)
    this.dropped.set(id, { until: now + backoffMs, backoffMs, at: now })
    this.host.log(`cable: ${serialPortName(entry.port.path)} dropped (${hostile ? 'flooding the port' : `${entry.faults.length} faults in a minute: ${errorKind(error)}`}) — this dial alone; its port is looked at again in ${Math.round(backoffMs / 1000)} s [usb ${id}]`)
    // Off this call stack: the session is in the middle of the call that failed, and stop() waits on it.
    setTimeout(() => {
      if (this.entries.get(id) !== entry) return
      this.entries.delete(id)
      this.keepFocus(id, entry.session)
      void entry.session.stop().finally(() => this.publish())
    }, 0)
  }

  /** The dial whose input the desk is handling, through what that call waits on: for the counts kept by dial. */
  dialNow(): string | undefined { return this.handling.getStore() }

  /**
   * One status out, carrying every device.
   *
   * The flat fields name the device a single-device window would have been shown anyway — the one
   * taking an update if there is one, otherwise the first attached. `devices` is the whole desk, which
   * is what a settings pane needs: it has to say WHICH robot it is changing, and until this existed the
   * fleet picked one row and discarded the rest.
   */
  private publish(): void {
    const devices = this.devices()
    const live = devices.filter(s => s.attached)
    const primary = live.find(s => s.updating) ?? live[0]
    this.host.onDialStatus?.({ ...(primary ?? { attached: false }), devices })
  }

  /**
   * Every device this computer can see, newest reading. Ordered as they were discovered. A port that
   * never opened keeps a row while it has a problem, so the person reads why (no access to the tty).
   */
  devices(): DialStatus[] {
    const told = [...this.unanswered].filter(([, held]) => held.stage === 'told')
      .map(([id, held]): DialStatus => ({ id, attached: false, board: held.board, problem: UNANSWERED_NOTICE }))
    return [...[...this.entries.values()].map(e => e.status).filter(s => s.attached || s.settings || s.problem), ...told]
  }

  /**
   * Change one device's settings. Addressed, not broadcast: every other method here reaches every
   * device on purpose — they all show the same desktop — but a preference belongs to the glass it is
   * set on, and sending it to the whole desk would change a robot nobody was looking at.
   */
  async setSettings(id: string, patch: Parameters<Surface['setSettings']>[0]): Promise<{ ok: boolean; error?: string }> {
    const entry = this.entries.get(id)
    if (!entry) return { ok: false, error: 'That device is not plugged into this computer.' }
    if (!entry.status.attached) return { ok: false, error: 'That device is unplugged.' }
    try {
      if (!await entry.session.setSettings(patch)) return { ok: false, error: 'The device did not take the change.' }
      return { ok: true }
    } catch (error) {
      this.host.log(`cable: ${serialPortName(entry.port.path)} settings: ${errorKind(error)}`)
      return { ok: false, error: 'The device did not take the change.' }
    }
  }

  /** Every dial's answer to `name`, undefined from one whose call threw (logged). */
  private async each<K extends keyof Surface>(name: K, ...args: Surface[K] extends (...args: infer A) => unknown ? A : never): Promise<unknown[]> {
    // Settled, not all: a host.log that throws in a catch must not reject send() for every other dial's call.
    return (await Promise.allSettled([...this.entries.values()].map(async entry => {
      try {
        const method = entry.session[name] as (...args: unknown[]) => Promise<unknown>
        return await method.apply(entry.session, args)
      } catch (error) { this.host.log(`cable: ${serialPortName(entry.port.path)} ${name}: ${errorKind(error)}`) }
    }))).map(result => result.status === 'fulfilled' ? result.value : undefined)
  }
  private async send<K extends keyof Surface>(name: K, ...args: Surface[K] extends (...args: infer A) => unknown ? A : never): Promise<void> {
    await this.each(name, ...args)
  }
  syncAgents(...args: Parameters<Surface['syncAgents']>) { return this.send('syncAgents', ...args) }
  syncSwarms(...args: Parameters<Surface['syncSwarms']>) { return this.send('syncSwarms', ...args) }
  syncMachines(...args: Parameters<Surface['syncMachines']>) { return this.send('syncMachines', ...args) }
  followApp(...args: Parameters<Surface['followApp']>) { return this.send('followApp', ...args) }
  followLocal(...args: Parameters<Surface['followLocal']>) { return this.send('followLocal', ...args) }
  viewChanged() { return this.send('viewChanged') }
  replaceNotifications(...args: Parameters<Surface['replaceNotifications']>) { return this.send('replaceNotifications', ...args) }
  /** The Needs you rows changed: each dial that holds them is told, by what it was told before. */
  syncNeeds() { return this.send('syncNeeds') }
  agentSeen(...args: Parameters<Surface['agentSeen']>) { return this.send('agentSeen', ...args) }
  // dial-rang.json is told here, with no dial plugged in too: a request closed while none was keeps nothing silent after
  // a restart, and one the core asks again keeps its entry (#6157).
  question(...args: Parameters<Surface['question']>) {
    this.host.rang?.open(args[1])
    return this.send('question', ...args)
  }
  hold(...args: Parameters<Surface['hold']>) {
    this.host.rang?.open(args[1])
    return this.send('hold', ...args)
  }
  questionClose(...args: Parameters<Surface['questionClose']>) {
    this.host.rang?.closed(args[1])
    return this.send('questionClose', ...args)
  }
  turnStarted(...args: Parameters<Surface['turnStarted']>) { return this.send('turnStarted', ...args) }
  turnStep(...args: Parameters<Surface['turnStep']>) { return this.send('turnStep', ...args) }
  turnReply(...args: Parameters<Surface['turnReply']>) { return this.send('turnReply', ...args) }
  turnStats(...args: Parameters<Surface['turnStats']>) { return this.send('turnStats', ...args) }
  turnDone(...args: Parameters<Surface['turnDone']>) { return this.send('turnDone', ...args) }
  summary(...args: Parameters<Surface['summary']>) { return this.send('summary', ...args) }
  turnError(...args: Parameters<Surface['turnError']>) { return this.send('turnError', ...args) }
  quotaReplaced(...args: Parameters<Surface['quotaReplaced']>) { return this.send('quotaReplaced', ...args) }
  stoppedMidTurn(...args: Parameters<Surface['stoppedMidTurn']>) { return this.send('stoppedMidTurn', ...args) }
  /** The computer unlocked: each dial that says `wake` is woken. */
  wake(): Promise<void> { return this.turnGlass('wake') }
  /** The computer locked: each dial that says `glass` turns its glass off. */
  sleep(): Promise<void> { return this.turnGlass('sleep') }
  /** Sends `state` to every dial unless it is the one they hold: the Desktop and Harness Device may each tell it, and
   *  again after a restart, and a second `wake` would light a glass the person turned off with the button (#6434). A
   *  change always goes, so an unlock, lock and unlock in a moment never leave the glass dark. The line counts the dials
   *  it reached and names none. */
  private async turnGlass(state: 'wake' | 'sleep'): Promise<void> {
    if (state === this.glass) return
    this.glass = state
    const reached = (await this.each(state)).filter((sent) => sent === true).length
    this.host.log(`cable: ${glassLine(state, `dials=${reached}`)}`)
  }
  /** The pet mapping changed: every live dial is brought in line, each on its own link. */
  petsChanged() { return this.send('petsChanged') }
  /**
   * The Devices tab shows ONE pet state. With several dials attached it is the first attached one (discovery
   * order), the same choice `publish` makes for the flat status; a pull-down per dial is a later concern.
   */
  petDial(): ReturnType<Surface['petDial']> {
    for (const entry of this.entries.values()) {
      if (entry.attached && entry.session.petDial) return entry.session.petDial()
    }
    return { supported: false, held: [], sending: null, errors: {} }
  }
}
