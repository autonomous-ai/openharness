// The serial port under the cable protocol: finding the dial, opening it raw, reading and writing bytes.
//
// No native dependency, deliberately. This CLI ships as one bundled JavaScript file with seven pure-JS
// dependencies; a serial library would be its first native module and would drag node-gyp, prebuilds and
// a per-platform release matrix into a distribution that is currently a download. A tty is a file, `stty`
// puts it in raw mode, and that is the whole of what this needs.
// On Windows a COM port is neither, so harness-serial.exe (serial/) holds it and this file talks to its stdio
// (windowsSerial.ts): still no native module.
import { execFile, type ChildProcess } from 'node:child_process'
import { closeSync, constants, existsSync, lstatSync, openSync, readFileSync, readSync, readdirSync, watch } from 'node:fs'
import { basename } from 'node:path'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { promisify } from 'node:util'
import { errorKind } from '../lib/log.js'
import { portAccessProblem } from './portAccess.js'
import { portStream } from './portStream.js'
import type { CommandFor } from './windowsSerial.js'

// The Windows half brings the CLI's config and host lookup with it. The Unix path and the real-port
// fixtures bundled from this file never need them; a static import broke all eight real-PTY cases.
const windows = () => import('./windowsSerial.js')

const runFile = promisify(execFile)

// One ioreg or stty that never returned used to hold discovery (or a port open) until the daemon restarted,
// and said nothing. execFile's `timeout` kills the child; the race below ends the wait even if the kill
// does not, since execFile settles only once the child has exited.
const TOOL_TIMEOUT_MS = 5000

/** A system tool (ioreg, stty) that did not answer in time. */
export class SerialToolTimeoutError extends Error {
  override readonly name = 'SerialToolTimeoutError'
  constructor(readonly tool: string) { super(`${tool} did not answer in ${TOOL_TIMEOUT_MS / 1000} s`) }
}

function withinToolTimeout<T>(tool: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SerialToolTimeoutError(tool)), TOOL_TIMEOUT_MS) })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

// Darwin's O_EXLOCK (sys/fcntl.h). Node accepts it as an open flag but does not
// expose the constant. The kernel arbitrates competing opens across users;
// lsof cannot see another macOS account's descriptors and also has a TOCTOU race.
const DARWIN_O_EXLOCK = 0x20

/** The SoC's own USB peripheral. The dial exposes this and nothing else — measured, see findDialPort. */
export const DIAL_VENDOR_ID = 0x303a
export const DIAL_PRODUCT_ID = 0x1001

/**
 * The Watcher's WCH CH342, a two-channel USB-UART bridge with one USB serial number. Its function MI_02 is the
 * ESP32-S3's UART, the Eye; MI_00 (likely the Himax's) is never returned. A real UART, unlike the dial's USB-Serial/JTAG,
 * so the rate set on open is the one the wire runs at.
 */
export const EYE_VENDOR_ID = 0x1a86
export const EYE_PRODUCT_ID = 0x55d2
export const EYE_INTERFACE = 2
export const EYE_BAUD = 921_600

// macOS hangs each CH342 callout under its channel's CDC data interface, one above the control interface: 3 for
// MI_02, 1 for its sibling (measured on the Mac Studio with the Watcher plugged in, 2026-12-11).
const EYE_DARWIN_DATA_INTERFACE = EYE_INTERFACE + 1

/**
 * The one way a log line prints a dial's serial port, unchanged: the port's name (`/dev/cu.usbmodem1101`, `COM4`) is a
 * device's name, not the person's content (the 2026-11-19 log sweep's answer 5, kept by the 2026-11-21 log spec), and
 * it is what someone needs to tell two dials apart. architecture.failureLogs.spec.ts reads this call as safe by name.
 */
export function serialPortName(path: string): string {
  return path
}

export interface DialPort {
  path: string
  vendorId: number
  productId: number
  serialNumber?: string
  /**
   * Which ATTACHMENT of that device this is: macOS's per-enumeration `sessionID`, Linux's bus:devnum.
   * It changes when the device is unplugged and plugged back in, and stays put while it sits there,
   * INCLUDING across a reset or a reflash over USB-Serial/JTAG (measured: esptool's hard reset leaves
   * the sessionID as it was). So it lets a verdict about a board ("not a dial") outlast a daemon restart
   * and end at an unplug, but it cannot say the board was reflashed; the fleet watches for that.
   */
  session?: string
  /** Set only on an Eye's port, always EYE_INTERFACE: the CH342 function it is, so its two channels never share an entry. */
  iface?: number
}

export function isEyePort(port: DialPort): boolean {
  return port.vendorId === EYE_VENDOR_ID && port.productId === EYE_PRODUCT_ID && port.iface === EYE_INTERFACE
}

/**
 * Find the dial's tty, matching on the USB id and nothing else.
 *
 * Never by name and never by "the only one there": names are localised and unstable, and a laptop has
 * other serial devices — this machine answers with `/dev/cu.debug-console` before anything else, which a
 * loose match happily returns.
 *
 * On macOS the ids and the device path live on DIFFERENT nodes of the `ioreg` tree: the USB device node
 * carries idVendor/idProduct, and IOCalloutDevice hangs several levels below it under the CDC driver. So
 * this arms a subtree at the matching node's indentation and takes the first path inside it. A flat scan
 * pairs a vendor id with whatever path happens to come next in the dump, which is a different device.
 */
export async function findDialPort(): Promise<DialPort | null> {
  return (await findDialPorts()).find(port => !isEyePort(port)) ?? null
}

/** Every matching USB device; each gets its own protocol session. */
export async function findDialPorts(): Promise<DialPort[]> {
  if (process.platform === 'darwin') return findDarwin()
  if (process.platform === 'linux') return findLinuxPorts()
  if (process.platform === 'win32') return (await windows()).windowsDialWatch().ports()
  return []
}

type WatchDir = (dir: string, options: { persistent: boolean }, listener: (event: string, name: string | null) => void) =>
  { on(event: 'error', listener: (error: Error) => void): unknown; close(): void }

declare const __DARWIN_DEV_WATCH__: string | undefined

/** Starts the macOS /dev watch helper; null at once when the build pins none. */
export type SpawnDevWatch = () => Promise<ChildProcess> | null

/** The /dev watch helper build-bundle.mjs pins. devWatch.ts is imported late, as windowsSerial.ts is: it brings the
 * CLI's config with it, which the real-port fixtures bundled from this file never need. */
export function spawnBundledDevWatch(): Promise<ChildProcess> | null {
  if (typeof __DARWIN_DEV_WATCH__ !== 'string') return null
  const source = __DARWIN_DEV_WATCH__
  return import('./devWatch.js').then((devWatch) => devWatch.startDevWatch(source))
}

// The helper prints only its header and `dev`: a partial line longer than this is neither, and is dropped up to its
// newline, so what the parser keeps stays bounded.
const DEV_WATCH_MAX_LINE = 64

/**
 * Calls `signal` when the OS says a serial device may have arrived, so the fleet scans at once rather than at its
 * next tick (a replug's slow ring, #4580). Returns the unsubscribe, or undefined where there is no cheap signal.
 * The tick stays on every OS: it finds the dial when a watch fails.
 */
export function watchDialArrivals(signal: () => void, log: (line: string) => void,
                                  deps: { platform: NodeJS.Platform; watch: WatchDir; spawnDevWatch: SpawnDevWatch } =
                                    { platform: process.platform, watch, spawnDevWatch: spawnBundledDevWatch }): (() => void) | undefined {
  if (deps.platform === 'linux') {
    // A dial is ttyACMn, one behind a USB-serial bridge ttyUSBn. Not persistent: the watch alone never keeps the daemon up.
    // Only a node made or removed ('rename'): before Linux 6.19 (fsnotify 635bc4de) every write to a device in /dev is
    // a 'change' too, so the daemon's own writes to an attached dial would each start a scan.
    const watcher = deps.watch('/dev', { persistent: false }, (event, name) => {
      if (event === 'rename' && name && /^tty(ACM|USB)\d/.test(name)) signal()
    })
    watcher.on('error', (error) => {
      log(`cable: /dev watch failed (${errorKind(error)}) — a new dial is found by the next scan`)
      watcher.close()
    })
    return () => watcher.close()
  }
  if (deps.platform === 'win32') {
    // harness-serial's watch prints a line on each COM port arrival or removal (CM_Register_Notification).
    // An import that fails is said by the scan, which imports the same file.
    let off: (() => void) | undefined
    let ended = false
    windows().then((win) => { if (!ended) off = win.windowsDialWatch().onChange(signal) }, () => {})
    return () => { ended = true; off?.() }
  }
  // macOS: fs.watch('/dev') hears nothing on devfs, so a helper of our own (native/darwin-dev-watch.c) blocks in
  // kevent() on /dev and prints `dev` each time a node there is made or removed. It only says when to look:
  // createDarwinDialFinder's /dev fingerprint still decides whether ioreg runs. A build with no helper has the tick alone.
  const started = deps.spawnDevWatch()
  if (!started) return undefined
  let child: ChildProcess | undefined
  let stopped = false
  let ended = false
  // Said once, and not for the daemon's own kill: the tick finds a new dial from here on, and no respawn follows.
  const end = (kind: string) => {
    if (ended || stopped) return
    ended = true
    log(`cable: /dev watch ended (${kind}) — a new dial is found by the next scan`)
  }
  // Its stdin's end alone lets the helper exit 0; the kill makes sure.
  const stop = (helper: ChildProcess) => { helper.stdin?.end(); helper.kill() }
  started.then((helper) => {
    child = helper
    // Heard even when the unsubscribe came first: a failed spawn's 'error' comes after the child is handed back,
    // and an 'error' nobody hears throws. Its stdin's EPIPE once it has gone is said by its exit.
    helper.on('error', (error) => end(errorKind(error)))
    helper.on('exit', (code, killedBy) => end(code !== null ? `exit ${code}` : String(killedBy)))
    helper.stdin?.on('error', () => {})
    if (stopped) { stop(helper); return }
    let partial = ''
    let dropping = false
    helper.stdout?.setEncoding('utf8')
    helper.stdout?.on('data', (chunk: string) => {
      const lines = (partial + chunk).split('\n')
      partial = lines.pop() ?? ''
      for (const line of lines) {
        if (dropping) dropping = false
        else if (line === 'dev' && !ended && !stopped) signal()
      }
      if (partial.length > DEV_WATCH_MAX_LINE) { partial = ''; dropping = true }
    })
  }, (error) => end(errorKind(error)))
  return () => {
    stopped = true
    if (child) stop(child)
  }
}

/**
 * Is another process holding this tty open right now?
 *
 * The daemon looks at every USB Espressif board on the desk, and most of them are not dials: they are
 * somebody's work in progress, with esptool, `idf.py monitor` or a serial console on the other end. Two
 * readers on one tty interleave bytes, and that corrupts a flash or a log, so a port somebody else has
 * open is left alone and looked at again later. Cannot tell (no `lsof`, a timeout) reads as free: a
 * daemon that never opens anything because a tool is missing would be worse than one that sometimes does.
 */
export async function portInUse(path: string): Promise<boolean> {
  // Windows has no lsof, and needs none: a COM port is exclusive, so harness-serial's probe opening it is the answer.
  if (process.platform === 'win32') return (await windows()).windowsPortInUse(path)
  const pids = (out: unknown) => String(out ?? '').split('\n').map(l => Number(l.trim())).filter(n => n > 0 && n !== process.pid)
  try {
    const { stdout } = await runFile('lsof', ['-t', '--', path], { timeout: 5000 })
    return pids(stdout).length > 0
  } catch (error) {
    // lsof exits 1 when nothing has the file open, but also when it lists holders and warns about
    // something else (a stale network mount is enough), so what it printed counts either way.
    return pids((error as { stdout?: unknown }).stdout).length > 0
  }
}

/** Indentation column of an ioreg line — the tree's only structure. */
function depthOf(line: string): number {
  const m = line.match(/^[\s|+-]*/)
  return m ? m[0].length : 0
}

// `ioreg` costs CPU on every run, even with no dial attached: ~150 ms for the whole-USB query on 2026-10-06
// (~7.5% of a core at a scan every 2 s), 7.5 s of kernel time for it on a Mac with DriverKit HID devices on
// 2026-11-14, and still ~70 ms for the serial-port query that replaced it (runIoreg below, the same Mac). So it
// runs only when /dev/cu.* changes (~0.3 ms to fingerprint two cu.* nodes, measured 2026-10-06).
// `ino` is in the fingerprint because a re-plug makes a new devfs node, and that attachment is what moves
// `session`. No mtime/ctime: I/O on an open tty bumps them, defeating the gate exactly when a dial is
// attached. Every 5 min is a safety net (~0.02%); no name filter, so an odd name is never invisible.
// devfs and the IORegistry do not change atomically, so a scan on a plug/unplug edge can see a missing or
// phantom port; a scan that followed a change, or that lists a port whose /dev node is gone, is therefore
// confirmed by another (one extra ioreg per edge, and one per call while the IORegistry lags an unplug).
const DIAL_RESCAN_MS = 300_000

export function createDarwinDialFinder(deps: { listDev: () => string[]; runIoreg: () => Promise<string>; now: () => number }) {
  let last: { settled: boolean; fingerprint: string | null; ports: DialPort[]; at: number } | null = null
  return async (): Promise<DialPort[]> => {
    let entries: string[] | null
    try { entries = deps.listDev().sort() } catch { entries = null }
    const fingerprint = entries && entries.join('\n')
    const age = last ? deps.now() - last.at : -1 // a clock stepped back (age < 0) must not pin the cache; '' is a valid fingerprint
    if (!(last && last.settled && fingerprint !== null && fingerprint === last.fingerprint && age >= 0 && age < DIAL_RESCAN_MS)) {
      const prev = last // read before the await; the first scan ever is not an edge
      const ports = parseDarwinDialPorts(await withinToolTimeout('ioreg', deps.runIoreg()))
      const names = new Set((entries ?? []).map(entry => entry.replace(/:\d+:\d+$/, '')))
      last = { settled: (!prev || prev.fingerprint === fingerprint) && ports.every(port => names.has(basename(port.path))), fingerprint, ports, at: deps.now() }
    }
    return last.ports.map(port => ({ ...port }))
  }
}

const findDarwin = createDarwinDialFinder({
  listDev: () => readdirSync('/dev').filter(name => name.startsWith('cu.')).map(name => {
    const { ino, rdev } = lstatSync(`/dev/${name}`, { bigint: true })
    return `${name}:${ino}:${rdev}`
  }),
  runIoreg: async () => {
    try {
      // Only the serial ports, each with the chain of nodes above it (-t): the USB device node in that chain carries
      // the ids, the serial number and the sessionID. Asking for every USB device with its whole subtree
      // (-c IOUSBHostDevice) also read the DriverKit HID drivers below a keyboard and a trackpad: 7.7 s wall, 7.5 s
      // of it in the kernel, 4.5 MB. The 5 s timeout ended every scan and no dial attached (2,282 failed scans in
      // one day's log, daemon 0.6.56, 2026-11-14). This query took 0.07 s wall, 0.06 s in the kernel and 336 KB on
      // the same Mac.
      return (await runFile('ioreg', ['-r', '-c', 'IOSerialBSDClient', '-t', '-w0', '-l'], { maxBuffer: 64 * 1024 * 1024, timeout: TOOL_TIMEOUT_MS })).stdout
    } catch {
      throw new Error('Could not enumerate USB dials')
    }
  },
  now: () => Date.now(),
})

export function parseDarwinDialPorts(dump: string): DialPort[] {
  const lines = dump.split('\n')
  const ports: DialPort[] = []
  const seen = new Set<string>()
  let armedAt: number | null = null
  let armedSerial: string | undefined
  let armedSession: string | undefined
  let serialNumber: string | undefined
  let session: string | undefined
  let vendor: number | undefined
  let product: number | undefined
  let armedEye = false
  // The last "bInterfaceNumber" read inside an armed CH342's subtree: the nearest interface above the next callout.
  let iface: number | undefined
  let nodeDepth = 0

  for (const line of lines) {
    // A new node resets what we have seen about the current one. `+-o` opens a node in this dump.
    if (line.includes('+-o')) {
      const d = depthOf(line)
      if (armedAt !== null && d <= armedAt) { armedAt = null; armedSerial = undefined; armedSession = undefined; armedEye = false; iface = undefined }
      nodeDepth = d
      vendor = undefined
      product = undefined
      serialNumber = undefined
      session = undefined
      continue
    }

    if (line.includes('"idVendor"')) vendor = Number(line.split('=')[1]?.trim())
    if (line.includes('"idProduct"')) product = Number(line.split('=')[1]?.trim())
    if (armedEye && line.includes('"bInterfaceNumber"')) iface = Number(line.split('=')[1]?.trim())
    if (line.includes('"USB Serial Number"')) {
      serialNumber = line.split('=')[1]?.trim().replace(/^"|"$/g, '')
      if (armedAt === nodeDepth) armedSerial = serialNumber
    }
    // The USB device node's own sessionID (the interfaces below it carry ones of their own). Kept as it is read,
    // like the serial number, because the node may list it before its ids: the real dump of 2026-11-14 does, and
    // a parser that waited for the match never set `session` on macOS.
    if (line.includes('"sessionID"')) {
      session = line.split('=')[1]?.trim()
      if (armedAt === nodeDepth) armedSession = session
    }
    if (armedAt === null) {
      const dial = vendor === DIAL_VENDOR_ID && product === DIAL_PRODUCT_ID
      const eye = vendor === EYE_VENDOR_ID && product === EYE_PRODUCT_ID
      if (dial || eye) { armedAt = nodeDepth; armedEye = eye; armedSerial = serialNumber; armedSession = session }
    }

    if (armedAt !== null && line.includes('"IOCalloutDevice"')) {
      const path = line.split('=')[1]?.trim().replace(/^"|"$/g, '')
      // A CH342 callout is the Eye only under MI_02's data interface; its sibling, or one with no interface read, is skipped.
      if (path && !seen.has(path) && (!armedEye || iface === EYE_DARWIN_DATA_INTERFACE)) {
        ports.push({
          path, vendorId: armedEye ? EYE_VENDOR_ID : DIAL_VENDOR_ID, productId: armedEye ? EYE_PRODUCT_ID : DIAL_PRODUCT_ID,
          ...(armedSerial ? { serialNumber: armedSerial } : {}),
          ...(armedSession ? { session: armedSession } : {}),
          ...(armedEye ? { iface: EYE_INTERFACE } : {}),
        })
        seen.add(path)
      }
    }
  }
  return ports
}

/** Every dial and Eye tty under `base` (exported for its spec, which builds a tree of its own). */
export function findLinuxPorts(base = '/sys/class/tty'): DialPort[] {
  // /sys is the id, /dev/ttyACM* is the path, and the symlink between them is the only honest pairing.
  if (!existsSync(base)) return []
  const ports: DialPort[] = []
  for (const name of readdirSync(base)) {
    if (!name.startsWith('ttyACM') && !name.startsWith('ttyUSB')) continue
    // The ids live on the USB device, a few directories up from the tty's own node.
    let dir = `${base}/${name}/device`
    // The first interface found going up: cdc_acm's ttyACM sits under the control interface it bound (`…:1.2` for
    // the CH342's MI_02), unlike macOS, which hangs the port under the data interface.
    let iface: number | undefined
    for (let hop = 0; hop < 4; hop++) {
      if (iface === undefined) {
        try { iface = parseInt(readFileSync(`${dir}/bInterfaceNumber`, 'utf8').trim(), 16) } catch { /* not an interface */ }
      }
      try {
        const vid = parseInt(readFileSync(`${dir}/idVendor`, 'utf8').trim(), 16)
        const pid = parseInt(readFileSync(`${dir}/idProduct`, 'utf8').trim(), 16)
        const eye = vid === EYE_VENDOR_ID && pid === EYE_PRODUCT_ID
        if ((vid === DIAL_VENDOR_ID && pid === DIAL_PRODUCT_ID) || (eye && iface === EYE_INTERFACE)) {
          let serialNumber: string | undefined
          try { serialNumber = readFileSync(`${dir}/serial`, 'utf8').trim() } catch { /* older USB descriptors */ }
          let session: string | undefined
          try {
            session = `${readFileSync(`${dir}/busnum`, 'utf8').trim()}:${readFileSync(`${dir}/devnum`, 'utf8').trim()}`
          } catch { /* no attachment identity: verdicts on this port are short-lived */ }
          ports.push({
            path: `/dev/${name}`, vendorId: vid, productId: pid,
            ...(serialNumber ? { serialNumber } : {}), ...(session ? { session } : {}), ...(eye ? { iface: EYE_INTERFACE } : {}),
          })
        }
        break
      } catch {
        dir = `${dir}/..`
      }
    }
  }
  return ports
}

/**
 * An open port, in raw mode, driven by the kernel's readiness notifications.
 *
 * The port coming and going — a flash, a crash, a nudged cable, the dial rebooting into a new image — is
 * the NORMAL case here, not the failure case. Everything about this class is written so that closing and
 * reopening is cheap and safe.
 */
export class SerialLink {
  private constructor(
    readonly path: string,
    private readonly stream: Duplex,
    private readonly onData: (chunk: Buffer) => void,
    private readonly onClosed: (why: string) => void,
    private readonly claimFd?: number,
  ) {
    stream.on('data', (chunk: Buffer) => {
      if (this.closed) return
      try { this.onData(chunk) }
      catch (error) { void this.close(errorKind(error)) }
    })
    stream.on('error', (error: Error) => { void this.close(errorKind(error)) })
    stream.once('end', () => { void this.close('end of stream') })
    stream.once('close', () => {
      this.streamClosed = true
      void this.close('end of stream')
    })
  }

  private closed = false
  private closePromise: Promise<void> | null = null
  private streamClosed = false

  static async open(
    path: string,
    onData: (chunk: Buffer) => void,
    onClosed: (why: string) => void,
    options: { baud?: number } = {},
  ): Promise<SerialLink> {
    if (process.platform === 'win32') return SerialLink.openWindows(path, onData, onClosed, undefined, options)
    // Before stty, whose "Permission denied" says nothing a person can act on.
    const denied = portAccessProblem(path)
    if (denied) throw denied
    // Keep the claim on a separate open description: libuv reopens/replaces
    // the stream's descriptor and would otherwise release this advisory lock.
    // Acquire it before stty can change a port another Harness is using.
    // On Linux there is no such lock, but the Eye's port (the one opened at a rate) is held all the same: stty's
    // close would otherwise be the tty's last, which with hupcl drops DTR and RTS, the CH342's lines to the ESP32's
    // reset, so the Eye would reboot between stty and the link's open.
    const claimFd = process.platform === 'darwin'
      ? openSync(path, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK | DARWIN_O_EXLOCK)
      : process.platform === 'linux' && options.baud !== undefined
        ? openSync(path, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK)
        : undefined
    let retainedClaim = false
    try {
      // Raw mode is not optional. Left in the default line discipline the tty maps CR to NL, strips the
      // eighth bit on some paths and echoes what we write back at us — and a mangled frame is
      // indistinguishable from a bad cable at the far end.
      //
      // `clocal` belongs with it: it tells the line discipline to ignore modem control lines, so losing
      // carrier — which is what unplugging a USB serial device looks like — does not hang the port up
      // underneath us.
      //
      // A rate only when asked, with 8N1: the Eye's CH342 is a real UART and runs at what is set here. The dial's
      // USB-Serial/JTAG has no rate, so its argv stays as it always was.
      const flag = process.platform === 'darwin' ? '-f' : '-F'
      const rate = options.baud === undefined ? [] : [String(options.baud), 'cs8', '-parenb', '-cstopb']
      await withinToolTimeout('stty', runFile('stty', [flag, path, ...rate, 'raw', 'clocal', '-echo', '-echoe', '-echok', '-echoctl', '-echoke', 'min', '1', 'time', '0'], { timeout: TOOL_TIMEOUT_MS }))

      // O_NOCTTY IS LOAD-BEARING, AND ITS ABSENCE KILLED THE DAEMON.
      //
      // The daemon is spawned detached, which makes it a session leader. A session leader that opens a tty
      // without this flag ACQUIRES it as its controlling terminal — and when the USB device is unplugged the
      // kernel sends SIGHUP to that terminal's process group. Default disposition for SIGHUP is terminate,
      // so pulling the cable killed the process outright: no exception, no stack, nothing for the
      // unhandledRejection guard to catch, and a log that simply stops mid-second.
      //
      // Measured 2026-08-24: the daemon died at the exact second the cable came out, every time, and the
      // dial then greeted an empty room until it timed out and showed no agents.
      // FileHandle.read either occupies a worker while idle or needs EAGAIN polling. A stream on libuv's
      // readiness does neither, short writes and backpressure included, without a polling timer
      // (portStream.ts); opening O_RDWR and enabling both sides makes it full duplex.
      const fd = openSync(path, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK)
      // A port whose far end is already gone is refused here, plainly: one read first, without waiting, ends
      // (0) or fails, other than with "nothing yet", and what it read is the dial's and is handed to the
      // stream ahead of the rest. It once stood between the stream and a reopen that waited forever for a
      // far end that had gone (measured 2026-10-06, 40 s); the stream opens nothing now (portStream.ts),
      // since the far end can also go just after this read.
      let early: Buffer | null = null
      try {
        const probe = Buffer.alloc(4096)
        const read = readSync(fd, probe, 0, probe.length, null)
        if (read === 0) throw Object.assign(new Error('the port has no far end'), { code: 'EOF' })
        early = probe.subarray(0, read)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') { closeSync(fd); throw error }
      }
      let stream: Socket
      try { stream = portStream(fd) }
      catch (error) { closeSync(fd); throw error }
      if (early) stream.unshift(early)
      // The stream owns the descriptor it was given, unless it is a terminal stream (a Node without the
      // pipe handle), which reopens the tty and owns a duplicate. Check the native handle exactly once so
      // neither path leaks a descriptor or closes it twice. The real-PTY tests cover ownership.
      const streamFd = (stream as Socket & { _handle: { fd: number } })._handle.fd
      if (streamFd !== fd) {
        try { closeSync(fd) }
        catch (error) { stream.destroy(); throw error }
      }
      const link = new SerialLink(path, stream, onData, onClosed, claimFd)
      retainedClaim = true
      return link
    } finally {
      if (!retainedClaim && claimFd !== undefined) closeSync(claimFd)
    }
  }

  /**
   * Windows: harness-serial.exe holds the port, and its stdio is the stream (windowsSerial.ts). There is no tty to
   * put in raw mode and no controlling terminal to refuse, so neither stty nor O_NOCTTY applies: the child sets the
   * DCB itself, and a COM port is exclusive without a claim. The write queue and close() below are the same.
   */
  static async openWindows(
    path: string,
    onData: (chunk: Buffer) => void,
    onClosed: (why: string) => void,
    command?: CommandFor,
    options: { baud?: number } = {},
  ): Promise<SerialLink> {
    const { openWindowsPort, windowsSerialCommand } = await windows()
    const open = (command ?? windowsSerialCommand)(['open', path, ...(options.baud === undefined ? [] : [String(options.baud)])])
    if (!open) throw Object.assign(new Error('harness-serial is not installed'), { code: 'ENOENT' })
    return new SerialLink(path, await openWindowsPort(open), onData, onClosed)
  }

  /**
   * Write every byte of ONE frame. libuv handles short writes without polling for capacity.
   *
   * ⚠️ SERIALISED, AND NOT AS A PRECAUTION. A tty accepts a few hundred bytes at a time, so an 8 KB
   * firmware slice takes several native writes before its callback completes. Frames
   * come from several places at once — the 5-second ping, the per-tick agent sync, a slice pump — and
   * without this queue a JSON frame lands in the MIDDLE of a firmware slice. The dial's decoder resyncs
   * past the wreckage, which costs it both frames, and the transfer then fails at the far end with a
   * checksum error that says nothing about whose fault it was.
   *
   * The firmware holds exactly this invariant on its own side (`s_tx_lock` in cable_link.c, "two tasks
   * sending at once cannot interleave halves of two frames"). This is the mirror of it. A failed write
   * must not strand the writes queued behind it, so the tail deliberately swallows the rejection — the
   * caller still receives it.
   */
  async write(bytes: Uint8Array): Promise<void> {
    if (this.closed) throw new Error('port closed')
    const next = this.tail.then(() => this.writeFrame(bytes))
    this.tail = next.catch(() => {})
    return next
  }

  private tail: Promise<void> = Promise.resolve()

  private async writeFrame(bytes: Uint8Array): Promise<void> {
    if (this.closed) throw new Error('port closed')
    await new Promise<void>((resolve, reject) => {
      this.stream.write(bytes, (error) => {
        if (error) reject(error)
        // Node 20 can invoke a cancelled native write's callback without an error
        // after destroying its stream. Do not acknowledge that interrupted frame.
        else if (this.closed || this.stream.destroyed) reject(new Error('port closed'))
        else resolve()
      })
    })
  }

  get isOpen(): boolean {
    return !this.closed
  }

  close(why = 'closed'): Promise<void> {
    if (this.closePromise) return this.closePromise
    this.closed = true
    let finish!: () => void
    this.closePromise = new Promise<void>((resolve) => { finish = resolve }).then(() => {
      try { if (this.claimFd !== undefined) closeSync(this.claimFd) }
      finally { this.onClosed(why) }
    })
    if (this.streamClosed) finish()
    else {
      this.stream.once('close', finish)
      this.stream.destroy()
    }
    return this.closePromise
  }
}
