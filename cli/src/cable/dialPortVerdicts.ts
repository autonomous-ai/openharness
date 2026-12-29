// What this computer has learned about the USB boards that are not dials.
//
// Every ESP32-S3 shares one USB id, so the daemon cannot tell a dial from a developer's own board
// without opening the port and listening. It does that ONCE, writes down the answer, and leaves the
// board alone after that. The record outlives the daemon, which restarts often, so the answer does not
// cost another probe each time. It stops holding when the board is unplugged (a new attachment,
// DialPort.session), when someone worked on it and let go (the fleet clears it: a flash is exactly how a
// board becomes a dial, and a reset over USB-Serial/JTAG does NOT change the attachment, measured), or
// when it gets old. A board that once greeted as a dial is remembered as one and never judged foreign
// again: a dial rebooting while the daemon restarts is silent too, and a verdict then strands it.
//
// The Eye's link (cable/eye/eyeLink.ts) keeps its own verdict here too: a CH342 board that did not greet as an Eye.
// Opening it resets it, so it is left alone on this attachment across restarts as a foreign board is, under the same
// rule, but only on an attachment it can identify. It is a field of its own, so it says nothing about dials. A board
// that once greeted as an Eye is marked as one and never stored as not one, as a dial is never judged foreign: a reopen
// landing in a boot loop, download mode or a stall is silent too, and the verdict would strand a real Eye 6 h, across
// restarts.
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { atomicWriteFile, jsonObject, readState } from '../lib/secureState.js'
import { isP4Board, type P4Board } from './fwPush.js'
import type { DialPort } from './serial.js'

/** A verdict about an attachment we can identify holds this long: the safety net for a board that
 *  changed without its USB attachment changing and without anyone being seen working on it. */
const KNOWN_FOR_MS = 6 * 60 * 60_000
/** A verdict about a port with no attachment identity is only a pause, since nothing says when it changes. */
const UNKNOWN_FOR_MS = 10 * 60_000

/** `board`: what a dial's greeting named it (`hello.board`), "pro" or "max" for a Harness Pro or Max; absent for a round dial.
 *  `notEye`: the Eye's link found it is not an Eye. `eye`: it greeted as an Eye. */
interface Verdict { session?: string; at: number; dial?: true; board?: string; notEye?: true; eye?: true }

const keyOf = (port: DialPort) => (port.serialNumber ?? port.path).toUpperCase()

/** Whether a verdict made on an attachment still speaks for [port]'s. */
function holds(verdict: Verdict, port: DialPort, now: number): boolean {
  const age = now - verdict.at
  if (verdict.session === undefined || port.session === undefined) return age < UNKNOWN_FOR_MS
  return verdict.session === port.session && age < KNOWN_FOR_MS
}

/** Did any board ever greet as a dial on this computer? Its mark is never removed (since CLI 0.4.54), so this says a dial
 *  was here before any newer record of one. An unreadable file says no. */
export function greetedAsDial(file: string): boolean {
  const read = readState(file, 'cache', jsonObject)
  return read.state === 'ok' && Object.values(read.value).some((v) => (v as Partial<Verdict> | null)?.dial === true)
}

export class DialVerdicts {
  private readonly foreign = new Map<string, Verdict>()
  /** The file could not be read (EACCES, EMFILE): this run keeps its verdicts in memory and writes nothing over it. */
  private unread = false

  constructor(private readonly file?: string, private readonly now: () => number = Date.now) {
    if (!file || !existsSync(file)) return
    // A file that cannot be parsed is set aside: start with no opinions, and write a new one on the next verdict.
    const read = readState(file, 'cache', jsonObject)
    this.unread = read.state === 'unreadable'
    if (read.state !== 'ok') return
    for (const [key, value] of Object.entries(read.value)) {
      const v = value as Partial<Verdict> | null
      if (v && typeof v.at === 'number') this.foreign.set(key, { at: v.at, ...(typeof v.session === 'string' ? { session: v.session } : {}), ...(v.dial === true ? { dial: true as const } : {}), ...(typeof v.board === 'string' ? { board: v.board } : {}), ...(v.notEye === true ? { notEye: true as const } : {}), ...(v.eye === true ? { eye: true as const } : {}) })
    }
  }

  /** Was this very attachment of this board already found not to be a dial? */
  isForeign(port: DialPort): boolean {
    const verdict = this.foreign.get(keyOf(port))
    if (!verdict || verdict.dial || verdict.notEye || verdict.eye) return false
    return holds(verdict, port, this.now())
  }

  /** Was this very attachment of this board already found not to be an Eye? */
  isNotEye(port: DialPort): boolean {
    const verdict = this.foreign.get(keyOf(port))
    return verdict?.notEye === true && holds(verdict, port, this.now())
  }

  /** Forget the verdict: somebody worked on this board since it was made. */
  clear(port: DialPort): void {
    if (this.kept(port)) return
    if (this.foreign.delete(keyOf(port))) this.save()
  }

  /** This board greeted as a dial: it is one, whatever a later silence looks like. `board` is its hello's. */
  markDial(port: DialPort, board?: string): void {
    const known = this.foreign.get(keyOf(port))
    if (known?.dial && (!board || known.board === board)) return
    const kept = board ?? known?.board
    // Its first greeting stays its time: greetedAt.
    this.foreign.set(keyOf(port), { at: known?.dial ? known.at : this.now(), dial: true, ...(kept ? { board: kept } : {}) })
    this.save()
  }

  /** When the board on that port, by its serial number or its path, first greeted as a dial. */
  greetedAt(id: string): number | undefined {
    const known = this.foreign.get(id.toUpperCase())
    return known?.dial === true ? known.at : undefined
  }

  /** The board, when this board greeted as `pro` or `max`: the one kind the fleet may reset over its cable (cableFleet.ts). */
  isP4(port: DialPort): P4Board | undefined {
    const known = this.foreign.get(keyOf(port))
    return known?.dial === true && isP4Board(known.board) ? known.board : undefined
  }

  markForeign(port: DialPort): void {
    if (this.kept(port)) return
    this.foreign.set(keyOf(port), { at: this.now(), ...(port.session ? { session: port.session } : {}) })
    this.save()
  }

  /** The board did not greet as an Eye: whether that is stored. A dial's or an Eye's mark stays: it is never removed.
   *  A port with no attachment id is not stored: nothing says when its board changed, so a stored pause would only
   *  keep a board plugged in again within it unopened; the link judges it once per plug-in instead. */
  markNotEye(port: DialPort): boolean {
    if (port.session === undefined || this.kept(port)) return false
    this.foreign.set(keyOf(port), { at: this.now(), notEye: true, session: port.session })
    this.save()
    return true
  }

  /** This board greeted as an Eye: it is one, whatever a later silence looks like. */
  markEye(port: DialPort): void {
    if (this.kept(port)) return
    this.foreign.set(keyOf(port), { at: this.now(), eye: true })
    this.save()
  }

  /** A mark that is never removed: the board greeted as a dial or as an Eye. */
  private kept(port: DialPort): boolean {
    const known = this.foreign.get(keyOf(port))
    return known?.dial === true || known?.eye === true
  }

  private save(): void {
    if (!this.file || this.unread) return
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      atomicWriteFile(this.file, JSON.stringify(Object.fromEntries(this.foreign)), 'cache')
    } catch { /* a verdict that cannot be saved is still in memory for this run */ }
  }
}
