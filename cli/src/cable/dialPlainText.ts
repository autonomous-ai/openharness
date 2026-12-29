/**
 * A dial's plain text, for its log (#5469). The ROM, the bootloader, a panic and every boot before the cable starts write
 * plain text, not frames, and the decoder steps over it. A boot loop then left nothing in the dial's log but counts: the
 * 0.1.36 Pro's ran 12.5 h with its cause unseen (#5467). So the lines it steps over are read here, and only a line of the
 * device's own output is kept: an ESP-IDF log line (`I (1234) tag: …`, as the dial's log frames already carry) or a ROM,
 * bootloader or panic line of a fixed list. A broken frame's bytes are stepped over too, and its JSON can carry a person's
 * words, so a line with `{`, `}` or `"` is never kept, nor one of any other shape, nor one with any byte that is not
 * printable ASCII (a frame's header, a UTF-8 letter of the person's words): that byte spoils its whole line, where ending
 * the line there would let the ASCII between two such letters pass. What a log line can echo, a URL, a path, an email,
 * an id or a token, is replaced by its kind; the line's own kind, time and tag stay.
 *
 * Bounded: the last PLAIN_LINES lines in PLAIN_BYTES, each cut at PLAIN_LINE_MAX; a tail is given at most once in
 * PLAIN_EVERY_MS and PLAIN_PER_HOUR times an hour per dial, across its sessions (the fleet makes a new one at each
 * replug), the ones held back counted on the next. The newest panic has bounds of its own, CRASH_LINES in CRASH_BYTES from
 * its first line, so the boot text after it does not push it out (#6430), and it does not wait out PLAIN_EVERY_MS. Its
 * registers and backtrace are not cut at PLAIN_LINE_MAX.
 */

export const PLAIN_LINES = 40
export const PLAIN_BYTES = 4096
export const PLAIN_LINE_MAX = 200
export const CRASH_LINES = 32
export const CRASH_BYTES = 4096
/** A backtrace is one line, about 22 letters a frame: this much of it, its innermost frames first. */
const BACKTRACE_MAX = 1024
/** Its addresses, and the panic's own word on where they stop. Whatever else follows is not the device's and is cut. */
const BACKTRACE = /^Backtrace:(?: *0x[0-9a-f]{8}:0x[0-9a-f]{8})+(?: *\|<-(?:CORRUPTED|CONTINUES))?/
export const PLAIN_EVERY_MS = 10 * 60_000
export const PLAIN_PER_HOUR = 6
/** A line longer than this as it arrives is no line of the device's: it is dropped whole. */
const RAW_LINE_MAX = 512
const HOUR_MS = 60 * 60_000

/** ESP-IDF's log line: its kind, its time in ms since boot, its tag. */
const LOG_LINE = /^[IWEDV] \(\d+\) [^\s:]+: /
/** The ROM's, the second-stage bootloader's and the panic handler's lines, by how they start. */
const DEVICE_PREFIXES = [
  'ESP-ROM:', 'Build:', 'rst:', 'load:', 'entry 0x', 'SPIWP:', 'mode:', 'Guru Meditation Error', 'Core  0 register dump',
  'Core  1 register dump', 'Backtrace:', 'Stack memory:', 'MEPC', 'MCAUSE', 'MTVAL', 'ELF file SHA256', 'Rebooting...',
  'abort() was called', 'assert failed:', '***ERROR***',
]
/** How a panic's text starts: its message, or what follows it where a half-sent frame spoiled that line. */
const CRASH_STARTS = ['Guru Meditation Error', 'abort() was called', 'assert failed:', '***ERROR***', 'Core  0 register dump',
  'Core  1 register dump', 'Backtrace:']
/** A panic's registers, names and hex values alone: kept inside a panic only. */
const REGISTERS = /^(?:[A-Z][A-Z0-9/]{0,8} *: 0x[0-9a-f]{8} *)+$/
/** A frame's JSON, never the device's own line. */
const FRAME_TEXT = /[{}"]/
const REDACTIONS: [RegExp, string][] = [
  [/\b[A-Za-z][\w+.-]*:\/\/\S+/g, '<url>'],
  [/[A-Za-z]:[\\/]\S*/g, '<path>'],
  [/[^\s@]+@[^\s@]+/g, '<email>'],
  [/(?<![\w.])(?:~|\.{1,2})?\/[\w.@~+-]+(?:\/[\w.@~+-]*)*/g, '<path>'],
  // A relative path: a segment with a letter in it, then one or more more. `heap=360671/270336` has none.
  [/(?<![\w.\/])(?=[\w.-]*[A-Za-z])[\w.-]+(?:\/[\w.-]+)+/g, '<path>'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>'],
  // A token has letters and digits; a name the device prints (RTCWDT_BROWN_OUT_RESET, a tag, a function) has no digit.
  [/(?=[A-Za-z0-9+=_]*\d)(?=[A-Za-z0-9+=_]*[A-Za-z])[A-Za-z0-9+=_]{20,}/g, '<token>'],
]
/** The image's own hash, which names the build a boot loop ran: no secret, and the line it is on says so. */
const IMAGE_HASH = /^ELF file SHA256: [0-9a-f]{64}$/
/** The hour's tails given and the ones held back since the last, per dial, across its sessions; a dial not heard from
 *  in an hour is let go. */
const GIVEN = new Map<string, { at: number[]; held: number }>()
/** The dials that greeted in this process: a boot-looping dial of ours sends no frame, and the fleet makes a new session
 *  for it at each try, so whether it is ours is the dial's, not the session's. One entry a dial, as its log's folder. */
const GREETED = new Set<string>()

export interface PlainTail { lines: string[]; held: number }

/** What a log line can echo, a URL, a path, an email, an id or a token, replaced by its kind; the build's hash stays: a
 *  plain line's, and the start of what a port sent. */
function redact(text: string): string {
  if (IMAGE_HASH.test(text)) return text
  for (const [pattern, kind] of REDACTIONS) text = text.replace(pattern, kind)
  return text
}

/** The start of what a port sent, kept to say what a board that is no dial sent as it is let go (#5905). */
export const HEAD_BYTES = 256
/** The ports whose start is given in one process: once each, for this many. */
export const HEAD_PORTS = 64
/** The stray bytes a reset leaves before the first line it prints. */
const STRAY_MAX = 4
const HEADED = new Set<string>()

/** True the first time for [dial] (its log's folder) in this process, while fewer than HEAD_PORTS were: the fleet makes
 *  a new session at each try of a port, every few seconds, and its start is the same each time. */
export function headOnce(dial: string): boolean {
  if (HEADED.has(dial) || HEADED.size >= HEAD_PORTS) return false
  HEADED.add(dial)
  return true
}

/**
 * The start of what a port sent, for its log (#5905): a board stuck in a boot loop or a panic that never greets says why.
 * Printable ASCII as itself, a backslash doubled, CR and LF as \r and \n, any other byte as \xNN. Each run of printable
 * bytes is redacted alone, as a plain line is, so a redaction never reaches across a byte it cannot read. As for the plain
 * lines, a line ends at a CR or an LF, and only one that starts as the device's own is shown; any other is <text>, as is
 * one with a frame's JSON or a letter past ASCII in it: a person's words can be there (the port may open in the middle
 * of them), or a board of someone's own printing theirs.
 * [more]: the port sent more than [bytes], so the word under way at the cut is <cut> too: the start of a token or an
 * address is too short for its pattern to know it.
 */
export function plainHead(bytes: Uint8Array, more: boolean): string {
  let end = bytes.length
  if (more) while (end > 0 && bytes[end - 1] > 0x20 && bytes[end - 1] < 0x7f) end--
  let shown = ''
  let start = 0
  // A CR ends a line as an LF does, as for the plain lines: what follows it is judged on its own.
  for (let i = 0; i <= end; i++) {
    if (i < end && bytes[i] !== 0x0a && bytes[i] !== 0x0d) continue
    shown += headLine(bytes.subarray(start, i))
    if (i < end) shown += bytes[i] === 0x0a ? '\\n' : '\\r'
    start = i + 1
  }
  return shown + (more ? '<cut>' : '')
}

/** Where the device's own line starts, after any colour code or a reset's few stray bytes before it; -1 when it is none.
 *  More stray bytes than a reset leaves are someone's words, a letter past ASCII readable from its escapes. */
function deviceStart(line: Uint8Array): number {
  const text = Buffer.from(line).toString('latin1')
  const at = /^(?:[^\x20-\x7e\x1b]|\x1b\[[0-9;]*m)*/.exec(text)![0].length
  if (text.slice(0, at).replace(/\x1b\[[0-9;]*m/g, '').length > STRAY_MAX) return -1
  const rest = text.slice(at)
  return LOG_LINE.test(rest) || DEVICE_PREFIXES.some((p) => rest.startsWith(p)) ? at : -1
}

function headLine(line: Uint8Array): string {
  if (!line.length) return ''
  const at = deviceStart(line)
  // A frame's JSON, or a letter past ASCII after the line's start, spoils it whole, as for the plain lines.
  if (at < 0 || line.some((b, i) => b === 0x7b || b === 0x7d || b === 0x22 || (i >= at && b >= 0x80))) return '<text>'
  let shown = ''
  let run = ''
  const flush = () => {
    shown += redact(run).replaceAll('\\', '\\\\')
    run = ''
  }
  for (const b of line) {
    if (b >= 0x20 && b < 0x7f) {
      run += String.fromCharCode(b)
      continue
    }
    flush()
    shown += `\\x${b.toString(16).padStart(2, '0')}`
  }
  flush()
  return shown
}

export class DialPlainText {
  private line = ''
  /** The line under way is over long or holds a byte that is not printable ASCII: it is dropped whole at its end. */
  private spoiled = false
  /** 0: text; 1: after ESC; 2: inside a colour code (CSI), to its final byte. */
  private escape = 0
  private lines: { text: string; crash: boolean }[] = []
  /** Inside a panic's text. */
  private crashing = false
  private kept = 0

  /** [dial]: the dial's own name (its log's folder), so its tails share one cap across its sessions. */
  constructor(private readonly dial = '') {}

  /** Bytes the decoder stepped over, in order. */
  feed(bytes: Uint8Array): void {
    for (const b of bytes) {
      if (b === 0x0a || b === 0x0d) { this.escape = 0; this.end(); continue }
      if (this.escape === 1) { this.escape = b === 0x5b ? 2 : 0; continue }
      if (this.escape === 2) { if (b >= 0x40 && b <= 0x7e) this.escape = 0; continue }
      if (b === 0x1b) { this.escape = 1; continue }
      if (b >= 0x20 && b < 0x7f && this.line.length < RAW_LINE_MAX) this.line += String.fromCharCode(b)
      else if (b >= 0x20 && b < 0x7f && this.line.startsWith('Backtrace:')) {
        if (this.line.length < BACKTRACE_MAX) this.line += String.fromCharCode(b)
      } else if (b !== 0x09) this.spoiled = true
    }
  }

  /** The line under way, ended: the port closes or is let go, and no more of it comes. The decoder keeps a header's
   *  worth of bytes back, its line break among them, so the last line would otherwise never end. */
  flush(): void {
    this.escape = 0
    this.end()
  }

  /** The dial greeted: its text is ours to keep, in this session and the ones after it. */
  greeted(): void {
    GREETED.add(this.dial)
  }

  /** The dial greeted here, in this session or one before it. */
  ours(): boolean {
    return GREETED.has(this.dial)
  }

  /** The lines kept since the last call: the link line's count. */
  keptSince(): number {
    const n = this.kept
    this.kept = 0
    return n
  }

  /** The lines kept since the last tail, if a tail may be given at [now]; null when there are none, or it is too soon,
   *  which is counted. */
  take(now: number): PlainTail | null {
    if (!this.lines.length) return null
    for (const [dial, { at }] of GIVEN) if (at.length && now - at[at.length - 1] >= HOUR_MS) GIVEN.delete(dial)
    const state = GIVEN.get(this.dial) ?? { at: [], held: 0 }
    state.at = state.at.filter((at) => now - at < HOUR_MS)
    GIVEN.set(this.dial, state)
    const last = state.at[state.at.length - 1]
    const soon = last !== undefined && now - last < PLAIN_EVERY_MS && !this.lines.some((l) => l.crash)
    if (soon || state.at.length >= PLAIN_PER_HOUR) {
      state.held++
      return null
    }
    const tail = { lines: this.lines.map((l) => l.text), held: state.held }
    state.at.push(now)
    state.held = 0
    this.lines = []
    return tail
  }

  private end(): void {
    let line = this.line.trim()
    const spoiled = this.spoiled
    this.line = ''
    this.spoiled = false
    if (!line || spoiled || FRAME_TEXT.test(line)) return
    if (line.startsWith('Backtrace:')) line = BACKTRACE.exec(line)?.[0] ?? ''
    const starts = (prefixes: string[]) => prefixes.some((p) => line.startsWith(p))
    const registers = this.crashing && REGISTERS.test(line)
    if (!LOG_LINE.test(line) && !starts(DEVICE_PREFIXES) && !registers) return
    // The next boot's text ends a panic that was cut off before its own last line.
    if (LOG_LINE.test(line) || starts(['ESP-ROM:', 'rst:'])) this.crashing = false
    if (!this.crashing && starts(CRASH_STARTS)) {
      // The newest panic is the one held: an older one goes as any line does.
      for (const old of this.lines) old.crash = false
      this.crashing = true
    }
    // Names and hex alone hold nothing to redact, and a register's name can look like a path (S0/FP).
    const text = registers || line.startsWith('Backtrace:') ? line : redact(line).slice(0, PLAIN_LINE_MAX)
    this.lines.push({ text, crash: this.crashing && this.fits(true, CRASH_LINES - 1, CRASH_BYTES - text.length - 1) })
    if (starts(['Rebooting...'])) this.crashing = false
    this.kept++
    while (!this.fits(false, PLAIN_LINES, PLAIN_BYTES)) this.lines.splice(this.lines.findIndex((l) => !l.crash), 1)
  }

  /** The panic's lines held, or the others, are at most [lines] in [bytes]. */
  private fits(crash: boolean, lines: number, bytes: number): boolean {
    const held = this.lines.filter((l) => l.crash === crash)
    return held.length <= lines && held.reduce((sum, l) => sum + l.text.length + 1, 0) <= bytes
  }
}
