/**
 * A dial's plain text, for its log (#5469). The ROM, the bootloader, a panic and every boot before the cable starts write
 * plain text, not frames, and the decoder steps over it. A boot loop then left nothing in the dial's log but counts: the
 * 0.1.36 Pro's ran 12.5 h with its cause unseen (#5467). So the lines it steps over are read here, and only a line of the
 * device's own output is kept: an ESP-IDF log line (`I (1234) tag: …`, as the dial's log frames already carry) or a ROM,
 * bootloader or panic line of a fixed list. A broken frame's bytes are stepped over too, and its JSON can carry a person's
 * words, so a line with `{`, `}` or `"` is never kept, nor one of any other shape. What a log line can echo, a path, an
 * email or a token, is replaced by its kind; the line's own kind, time and tag stay.
 *
 * Bounded: the last PLAIN_LINES lines in PLAIN_BYTES, each cut at PLAIN_LINE_MAX; a tail is given at most once in
 * PLAIN_EVERY_MS and PLAIN_PER_HOUR times an hour, the ones held back counted on the next.
 */

export const PLAIN_LINES = 40
export const PLAIN_BYTES = 4096
export const PLAIN_LINE_MAX = 200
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
/** A frame's JSON, never the device's own line. */
const FRAME_TEXT = /[{}"]/
const REDACTIONS: [RegExp, string][] = [
  [/[A-Za-z]:\\\S*/g, '<path>'],
  [/(?<![\w.])(?:~|\.{1,2})?\/[\w.@~+-]+(?:\/[\w.@~+-]*)*/g, '<path>'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>'],
  [/[A-Za-z0-9+/=_]{20,}/g, '<token>'],
]

export interface PlainTail { lines: string[]; held: number }

export class DialPlainText {
  private line = ''
  private overlong = false
  /** 0: text; 1: after ESC; 2: inside a colour code (CSI), to its final byte. */
  private escape = 0
  private lines: string[] = []
  private bytes = 0
  private kept = 0
  private held = 0
  private given: number[] = []

  /** Bytes the decoder stepped over, in order. */
  feed(bytes: Uint8Array): void {
    for (const b of bytes) {
      if (this.escape === 1) { this.escape = b === 0x5b ? 2 : 0; continue }
      if (this.escape === 2) { if (b >= 0x40 && b <= 0x7e) this.escape = 0; continue }
      if (b === 0x1b) { this.escape = 1; continue }
      if (b >= 0x20 && b < 0x7f) {
        if (this.line.length < RAW_LINE_MAX) this.line += String.fromCharCode(b)
        else this.overlong = true
        continue
      }
      this.end()
    }
  }

  /** The line under way, ended: the port closes or is let go, and no more of it comes. The decoder keeps a header's
   *  worth of bytes back, its line break among them, so the last line would otherwise never end. */
  flush(): void {
    this.escape = 0
    this.end()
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
    this.given = this.given.filter((at) => now - at < HOUR_MS)
    const last = this.given[this.given.length - 1]
    if ((last !== undefined && now - last < PLAIN_EVERY_MS) || this.given.length >= PLAIN_PER_HOUR) {
      this.held++
      return null
    }
    const tail = { lines: this.lines, held: this.held }
    this.given.push(now)
    this.lines = []
    this.bytes = 0
    this.held = 0
    return tail
  }

  private end(): void {
    const line = this.line.trim()
    const whole = !this.overlong
    this.line = ''
    this.overlong = false
    if (!line || !whole || FRAME_TEXT.test(line)) return
    if (!LOG_LINE.test(line) && !DEVICE_PREFIXES.some((p) => line.startsWith(p))) return
    let kept = line
    for (const [pattern, kind] of REDACTIONS) kept = kept.replace(pattern, kind)
    kept = kept.slice(0, PLAIN_LINE_MAX)
    this.lines.push(kept)
    this.bytes += kept.length + 1
    this.kept++
    while (this.lines.length > PLAIN_LINES || this.bytes > PLAIN_BYTES) this.bytes -= this.lines.shift()!.length + 1
  }
}
