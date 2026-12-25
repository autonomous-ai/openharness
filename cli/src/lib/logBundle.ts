import { readdirSync, lstatSync, statSync, openSync, fstatSync, readSync, closeSync } from 'node:fs'
import { basename, join } from 'node:path'
import { REMOVALS_FILE, shortRemoval } from './signOut.js'
import { writeZip, type ZipEntry } from './zipWriter.js'
import { blankHome } from './blankHome.js'
import { accountHome } from './accountHome.js'

/**
 * The file a person sends when the dial got stuck: the last week of every log this product writes, in
 * one zip, secrets, email addresses and the home folder blanked.
 *
 *   app-YYYYMMDD.log, cli-YYYYMMDD.log   the desktop app's own log and its CLI transcript
 *   dial-YYYYMMDD.log                    the dial's console + the daemon's cable events (dialLog.ts),
 *                                        and usb-<serial>/dial-YYYYMMDD.log, one folder per device
 *   harness-device/app-YYYYMMDD.log      the Harness menu-bar app's own log
 *   harness.log (tail)                   the daemon's console — the last few MB, which is where today is
 *   sign-in-removals.log                 the last 20 sign-in removals, kept apart from harness.log (signOut.ts)
 *                                        in both, a removal says each process by its program, whichever version wrote it
 *   status.txt                           what the status commands printed, as the caller ran them
 *   README.txt                           when, which versions, what was included
 *
 * Shared by `harness logs export`, the desktop app's Settings ▸ Debug button and the menu-bar app's Export logs,
 * so the three produce the same bundle; both apps run this through the CLI rather than carrying a second copy.
 */
export interface LogBundleOptions {
  /** `~/.harness/logs` — the dated files. */
  logsDir: string
  /** `~/.harness/cli/data` — where `harness.log` is. */
  dataDir: string
  /** Days of dated logs to include, counting today. Default 7. */
  days?: number
  /** How much of the end of `harness.log` to take. Default 5 MB. */
  harnessLogTailBytes?: number
  /** Most bytes of devices' dial logs, newest day first across every device. Default 20 MB. */
  deviceLogCapBytes?: number
  now?: Date
  version: string
  /** Free text for the README — `harness status` output, the app's version, anything else known. */
  notes?: string[]
  /** Runs over every text file but the README before it is written, then `blankPersonal`. */
  redact: (text: string) => string
  /** The person's home folder (`accountHome()`): written `~` in every text file of the bundle, the README too. */
  home: string
  /** The menu-bar app's log folder. Only its `app-YYYYMMDD.log` files in the window are read. */
  deviceAppLogsDir?: string
  /** The text of `status.txt`. No file without it. */
  status?: string
}

const DATED = /^(app|cli|dial)-(\d{8})\.log$/
const DEVICE_DIR = /^usb-[A-Za-z0-9_-]+$/
const DEVICE_APP_LOG = /^app-(\d{8})\.log$/
const LOCAL_CHAR = /[A-Za-z0-9._%+-]/
const DOMAIN = /[A-Za-z0-9.-]+\.[A-Za-z]{2,}/y

/**
 * Blanks what the menu-bar app's own rule for an email address matches (`log.rs`), its local part held to the 64
 * characters an address allows: `/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g`, with the same output.
 * That regex in JavaScript tries every start of a run against it: unbounded, 100 KB of base64 or hex took 20 s; held to
 * 64, a 20 MB run (a device's day) took 4.4 s, and 9.3 s with an `@` before a 20 MB domain. So each `@` is found once,
 * its local part read back at most 64 characters and its domain matched once: 20 MB in under 0.2 s.
 */
function blankEmails(text: string): string {
  let out = '', from = 0
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    let start = at
    while (start > Math.max(from, at - 64) && LOCAL_CHAR.test(text[start - 1])) start--
    if (start === at) continue
    DOMAIN.lastIndex = at + 1
    if (!DOMAIN.test(text)) continue
    out += text.slice(from, start) + '<email>'
    from = DOMAIN.lastIndex
  }
  return out + text.slice(from)
}

/** Steps 2 and 3 of the bundle's blanking, after `redact`: email addresses, then the home folder. */
export function blankPersonal(text: string, home: string): string {
  return blankHome(blankEmails(text), home)
}

/** harness.log's own time, which starts each of its lines but the rest of one that had a line break. */
const TIME = String.raw`\d{4}-\d\d-\d\d [\d:.]{12}`
/** The lines before the first with a time. */
const UNTIMED_FIRST = new RegExp(String.raw`^(?!${TIME} )[^]*?(?:\n(?=${TIME} )|$)`)
/** A sign-in line or the one of the log's own trim (log.ts): its time, the rest of it, and the lines after it without a time. */
const SIGN_IN_OR_TRIM = new RegExp(String.raw`(?<=(?:^|\n)(${TIME}))( \[(?:auth\] sign-in|log\] trimmed) [^\n]*)([^]*?)(?=\n${TIME} |$)`, 'g')

/**
 * [text] with each sign-in removal as it is written now (`shortRemoval`). Before 0.7.98 its line held whole command lines,
 * and one with a line break went on over the lines after it, which have no time: these are left out. So are the first
 * lines without a time after a cut, the export's ([cut]) or the log's own trim, since what they belong to is gone with
 * it. An empty one stays: it says nothing. Every other line is copied as it is, and not looked at one by one: that took
 * a quarter longer for the whole export of 5 MB.
 */
function shortRemovals(text: string, cut: boolean, home: string): string {
  const whole = cut ? text.replace(UNTIMED_FIRST, (lines) => lines.replace(/[^\n]+\n?/g, '')) : text
  return whole.replace(SIGN_IN_OR_TRIM, (found, time: string, said: string, after: string) => {
    // The home goes first: 0.7.98 wrote it out, and a line with nothing else to shorten is no earlier one.
    const line = blankHome(time + said, home), short = shortRemoval(line)
    if (short === line && !said.startsWith(' [log]')) return found
    return short.slice(time.length) + after.replace(/\n[^\n]+/g, '')
  })
}

function ymd(d: Date): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}

/** `harness-logs-YYYYMMDD-HHMM.zip` — sortable, and says what it is in Finder. */
export function bundleFileName(now: Date): string {
  return `harness-logs-${ymd(now)}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}.zip`
}

/**
 * A log, read only as a file of its own: a link could point at any file of the person's. The file opened must be the
 * one looked at, so a log swapped for a link in between is not followed either.
 * With `tailBytes`, at most its last that many, in whole lines (`cut`): the line the cut lands in is dropped, since a
 * token or the home cut short is no longer what the blanking knows it by.
 */
function readLog(path: string, tailBytes = Infinity): { data: Buffer; mtime: Date; cut: boolean } {
  // Bigint stats: NTFS ids above 2^53 round alike as Numbers, so two files would pass as one (#5007).
  const seen = lstatSync(path, { bigint: true })
  if (!seen.isFile()) throw new Error(`${path} is not a regular file`)
  const fd = openSync(path, 'r')
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (opened.dev !== seen.dev || opened.ino !== seen.ino) throw new Error(`${path} changed while it was read`)
    const size = Number(opened.size), { mtime } = opened
    // From one byte before the cut, so a line that starts at the cut is kept.
    const from = Math.max(0, size - tailBytes - 1)
    const out = Buffer.alloc(size - from)
    // A log trimmed meanwhile reads short: only what was read is kept, never the zeros after it.
    const data = out.subarray(0, readSync(fd, out, 0, out.length, from))
    if (size <= tailBytes) return { data, mtime, cut: false }
    // No line break: all of it is the line the cut lands in.
    const lineEnd = data.indexOf(0x0a)
    return { data: lineEnd < 0 ? Buffer.alloc(0) : data.subarray(lineEnd + 1), mtime, cut: true }
  } finally {
    closeSync(fd)
  }
}

/** The bundle as bytes, plus what went into it — for the README and for the caller's own message. */
export function buildLogBundle(opts: LogBundleOptions): { zip: Buffer; included: string[] } {
  const now = opts.now ?? new Date()
  const days = opts.days ?? 7
  const cutoff = ymd(new Date(now.getTime() - (days - 1) * 86_400_000))
  const entries: ZipEntry[] = []
  const included: string[] = []
  const blank = (text: string) => blankPersonal(opts.redact(text), opts.home)

  if (opts.status !== undefined) {
    entries.push({ name: 'status.txt', data: Buffer.from(blank(opts.status)), mtime: now })
    included.push('status.txt')
  }

  // Only files and device folders, never a link: it could point at any file of the person's.
  let names: string[] = []
  try {
    names = readdirSync(opts.logsDir, { withFileTypes: true })
      .filter((f) => f.isFile() || (f.isDirectory() && DEVICE_DIR.test(f.name))).map((f) => f.name).sort()
  } catch { /* no logs directory yet */ }
  // Each device's dial logs are in a folder of their own, `usb-<serial>/` (cableFleet.ts). Reading only the top
  // level left a user's Harness Pro console out of the bundle sent about it stuck silent (20-26 Oct).
  names = names.flatMap((name) => {
    if (!DEVICE_DIR.test(name)) return [name]
    try {
      return readdirSync(join(opts.logsDir, name), { withFileTypes: true })
        .filter((f) => f.isFile() && f.name.startsWith('dial-')).map((f) => `${name}/${f.name}`).sort()
    } catch { return [] }
  })
  // A device's day may be 20 MB (dialLog.ts) and a desk may hold several, so their logs share one cap. Every device keeps
  // its newest day, as its tail when that does not fit: counting whole files once left out every device's logs when one
  // day was 20 MB and the line that says so. Older days follow, newest first, while there is room.
  const cap = opts.deviceLogCapBytes ?? 20 * 1024 * 1024
  const dayOf = (name: string) => DATED.exec(basename(name))?.[2] ?? ''
  const sizeOf = (name: string) => { try { return statSync(join(opts.logsDir, name)).size } catch { return 0 } }
  const deviceDays = names.filter((n) => n.includes('/') && dayOf(n) >= cutoff).sort((x, y) => dayOf(y).localeCompare(dayOf(x)))
  // deviceDays is newest first; reversed, each folder's newest day is the last one written into the map.
  const newestPerDevice = [...new Map([...deviceDays].reverse().map((n) => [n.split('/')[0], n])).values()]
  /** Bytes to take from the end of each device log; 0 leaves it out. */
  const take = new Map<string, number>()
  let room = cap
  newestPerDevice.sort((x, y) => sizeOf(x) - sizeOf(y)).forEach((name, i, all) => {
    const share = Math.min(sizeOf(name), Math.floor(room / (all.length - i)))
    take.set(name, share)
    room -= share
  })
  for (const name of deviceDays) {
    if (take.has(name)) continue
    const size = sizeOf(name)
    take.set(name, size <= room ? size : 0)
    if (size <= room) room -= size
  }
  for (const name of names) {
    const m = DATED.exec(basename(name))
    if (!m || m[2] < cutoff) continue
    const bytes = take.get(name)
    if (bytes === 0) { included.push(`${name} (left out to keep the bundle small)`); continue }
    try {
      const { data, mtime, cut } = readLog(join(opts.logsDir, name), bytes)
      entries.push({ name: `logs/${name}`, data: Buffer.from(blank(data.toString('utf8'))), mtime })
      included.push(cut ? `${name} (last ${Math.round(data.length / 1024)} KB)` : name)
    } catch { /* unreadable: skipped, said in the README below */ }
  }

  // Only the app's dated logs, and only files: its folder also holds what the app keeps, and a link could point anywhere.
  const appDir = opts.deviceAppLogsDir
  if (appDir) {
    let files: string[] = []
    try { files = readdirSync(appDir, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name).sort() } catch { /* the menu-bar app never ran here */ }
    for (const file of files) {
      const m = DEVICE_APP_LOG.exec(file)
      if (!m || m[1] < cutoff) continue
      try {
        const { data, mtime } = readLog(join(appDir, file))
        entries.push({ name: `logs/harness-device/${file}`, data: Buffer.from(blank(data.toString('utf8'))), mtime })
        included.push(`harness-device/${file}`)
      } catch { /* unreadable: skipped, said in the README below */ }
    }
  }

  try {
    const { data, mtime, cut } = readLog(join(opts.dataDir, 'harness.log'), opts.harnessLogTailBytes ?? 5 * 1024 * 1024)
    entries.push({ name: 'harness.log', data: Buffer.from(blank(shortRemovals(data.toString('utf8'), cut, opts.home))), mtime })
    included.push(`harness.log (last ${Math.round(data.length / 1024)} KB)`)
  } catch { /* no daemon log */ }

  // Kept apart because harness.log's trim can take its line (anh Dee's Mac, 2026-11-12): small and whole.
  try {
    const { data, mtime } = readLog(join(opts.dataDir, REMOVALS_FILE))
    // An earlier version kept the last 20 lines, whose first can be the rest of a removal.
    entries.push({ name: REMOVALS_FILE, data: Buffer.from(blank(shortRemovals(data.toString('utf8'), true, opts.home))), mtime })
    included.push(REMOVALS_FILE)
  } catch { /* no removal yet */ }

  const readme = [
    `Harness log bundle`,
    `exported: ${now.toISOString()}`,
    `cli: v${opts.version}`,
    `window: last ${days} day${days === 1 ? '' : 's'} (from ${cutoff})`,
    ...(opts.notes ?? []),
    ``,
    `included:`,
    ...(included.length ? included.map((n) => `  ${n}`) : ['  (nothing — no logs were found)']),
    ``,
    `Blanked before writing: secrets (tokens, keys, passwords, signed URLs), email addresses (<email>) and the home folder (~).`,
    `Never included: conversations and transcripts, prompts, voice, tokens, keys, passwords and sign-in files, any process's environment, project files.`,
    'status.txt: what `harness status` and `harness device claude|codex|vscode|cursor status --json` printed.',
    `logs/harness-device/: the Harness menu-bar app's own log.`,
    'The dial\'s firmware version is in harness.log: the `fw` on the `cable: dial … on fw …` line of each dial greeting.',
    `dial-*.log: the dial's own console (I/W/E lines, ticks since boot) interleaved with the daemon's`,
    `[daemon] cable events. 'alive up=' once a minute is the UI task's heartbeat; a gap in it while`,
    `[daemon] lines continue is a wedged UI task. 'boot: reset reason' after a session-up says why the`,
    `dial last rebooted; 'last:' lines are its log from just before a crash.`,
  ].join('\n')
  entries.unshift({ name: 'README.txt', data: Buffer.from(blankPersonal(readme, opts.home) + '\n'), mtime: now })

  return { zip: writeZip(entries), included }
}
