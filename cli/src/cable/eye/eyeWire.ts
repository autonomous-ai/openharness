// The Eye's words: the cable messages between the host and Harness Eye (agreed on #5153), the listener's lines
// (posted on #5157), and the bounds and copy the eye module and `harness eye` share.
//
// There is no consent step (the user's word on #5157): an ask's turn comes, the host sends `eye.look`, and the Eye
// captures with its red dot and LED lit. Off is the device's alone, so the host's vocabulary has no message that turns
// the Eye on, and the encoder writes only the fields each host message names, whatever a caller casts past the
// compiler.
//
// Everything the Eye sends is a device's bytes, so it is read field by field, each checked for its type and bound,
// and handed on as a new object of those fields alone.
import { PTY_HOST_PANE } from '../../lib/ptyHost/instance.js'
import { CABLE_MAX_PAYLOAD, CableType, encodeCableFrame } from '../cableFrame.js'

export const EYE_PRODUCT = 'eye'
/** The host's ask ids and the command's stream keys: 128 random bits, lower-case hex. */
export const EYE_ID = /^[0-9a-f]{32}$/
export const EYE_TEXT_MAX = 60
export const EYE_LISTEN_S = { min: 1, max: 30 } as const
export const EYE_IMAGE_MAX_BYTES = 256 * 1024
/** 16 kHz, 16-bit, mono. */
export const EYE_PCM_BYTES_PER_S = 32_000
/** The listener's keyed limit: the line's 5, and one more that the module itself refuses as busy. */
export const EYE_ASK_STREAMS = 6
/** The command's parents it sends, nearest first: the pane's own process is among the first few, so the cut keeps
 *  the proof, and a wrapper chain deeper than this (npx, a sandbox launcher) still fits one body. */
export const EYE_ANCESTORS_MAX = 32
/** A tmux pane; a pty host's (Windows) is PTY_HOST_PANE. */
const TMUX_PANE = /^%\d{1,9}$/
const isPid = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0

/** Who asks, as the command sends it and the module takes it: a tmux or pty host pane and 1 to EYE_ANCESTORS_MAX parents'
 *  pids; null for anything else. The command checks it too: a pane the module would refuse (a HARNESS_PANE set by hand
 *  on Windows) is no agent, not an Eye that did not answer. */
export function eyeCaller(pane: unknown, ancestors: unknown): { pane: string; ancestors: number[] } | null {
  return typeof pane === 'string' && (TMUX_PANE.test(pane) || PTY_HOST_PANE.test(pane))
    && Array.isArray(ancestors) && ancestors.length >= 1 && ancestors.length <= EYE_ANCESTORS_MAX && ancestors.every(isPid)
    ? { pane, ancestors }
    : null
}

export type EyeKind = 'look' | 'listen'
// frame: a Himax that will not start, or an image over the bound.
const FAIL_WHYS = ['dark', 'empty', 'blurry', 'covered', 'off', 'busy', 'frame'] as const
export type EyeFailWhy = (typeof FAIL_WHYS)[number]
export type EyeOutcome = 'sent' | 'timeout' | 'cancelled' | 'busy'
  | `fail-${Exclude<EyeFailWhy, 'busy'>}` | 'unplugged' // eye.fail busy is `busy`

export type EyeHostMessage =
  | { t: 'welcome'; proto: 1 }
  | { t: 'ping' }
  // The agreed field order: the Eye shows `agent · lab`, with `engine` below.
  | { t: 'eye.look'; ask: string; agent: string; lab: string; engine: string; kind: EyeKind; secs?: number }
  | { t: 'eye.close'; ask: string; why: 'cancelled' | 'timeout' }
  | { t: 'eye.queue'; next: Array<{ agent: string; lab: string }> }
  | { t: 'eye.show'; agent: string; text: string }

export type EyeMessage =
  | { t: 'hello'; product: string; fw: string; proto: number; boot: number } // boot: 0 to 2^32-1
  | { t: 'pong' }
  | { t: 'eye.frame.begin'; ask: string; bytes: number; sha256: string; w: number; h: number; mime: 'image/jpeg' }
  // The Eye streams sound as it records, so its sha256 exists only at the end.
  | { t: 'eye.sound.begin'; ask: string; bytes: number; rate: 16000; bits: 16; ch: 1 }
  | { t: 'eye.frame.end'; ask: string }
  | { t: 'eye.sound.end'; ask: string; sha256: string }
  | { t: 'eye.fail'; ask: string; why: EyeFailWhy }
  | { t: 'eye.state'; lens: 'clear' | 'covered' | 'unknown'; aimed: boolean; on: boolean }

// The listener's lines, as posted on #5157.
export type EyeAskLine =
  // current: the agent whose turn it is; kind: its look or listen.
  | { line: 'queued'; ahead: number; current: string; kind: EyeKind }
  // This ask's eye.look went out.
  | { line: 'capturing' }
/** An answer, each line with its own code (EYE_WHY_EXIT): one given with another does not compile. */
export type EyeDone = { done: 0; path: string } | { done: 4; why: EyeWhyOf<4> } | { done: 5; why: EyeWhyOf<5> }
  | { done: 6; why: EyeWhyOf<6> }
/** secs: a listen's, for "listened 5 s". */
export interface EyeActivity { at: number; agent: string; lab: string; kind: EyeKind; secs?: number; outcome: EyeOutcome }

/** Every `why` the module or the command says, in one place. Each of `eye.fail`'s reasons is a key of its own, but
 *  frame, which says noPhoto or noSound. */
export const EYE_WHY = {
  // the approved mockup's words
  dark: 'Too dark. Turn on a light.',
  empty: 'Nothing in view. Ask a person to aim the Eye.',
  blurry: 'Blurry. Move the Eye closer.',
  covered: 'Lens covered. Ask a person to uncover it.',
  off: 'The Eye is off. Ask a person to turn it on.',
  noPhoto: 'No photo came through. Ask again.',
  noSound: 'No sound came through. Ask again.',
  noEye: 'No Eye on this computer.',
  notAgent: 'Run it in a Harness agent.',
  guest: "The Eye is for this computer's own agents.",
  unnamed: "The Eye can't name this engine.",
  update: 'Update Harness.',
  lineFull: 'The Eye is busy: 4 in line.',
  asked: 'You already asked.',
  busy: 'The Eye is busy. Ask again.',
  showGap: 'One line every 2 s.',
  noTurn: 'No turn in 5 min. Ask again.',
  deleted: 'deleted in 10 min',
} as const

/** The exit code `harness eye` gives with each of EYE_WHY's lines; `deleted` goes to stderr with a path. EyeDone holds
 *  every answer of the module and the command to it, and the Eye skill's check reads it (eye/skill.spec.ts). */
export const EYE_WHY_EXIT = {
  dark: 4, empty: 4, blurry: 4, covered: 4, off: 4, noPhoto: 4, noSound: 4,
  noEye: 5, notAgent: 5, guest: 5, unnamed: 5, update: 5,
  lineFull: 6, asked: 6, busy: 6, showGap: 6, noTurn: 6,
  deleted: 0,
} as const satisfies Record<keyof typeof EYE_WHY, 0 | 4 | 5 | 6>
type EyeWhyName = keyof typeof EYE_WHY
/** EYE_WHY's lines that come with exit [code]. */
export type EyeWhyOf<code extends number> =
  { [name in EyeWhyName]: (typeof EYE_WHY_EXIT)[name] extends code ? (typeof EYE_WHY)[name] : never }[EyeWhyName]

/** One Json cable frame of a host message. Throws for any other `t`: the host says nothing else to the Eye. */
export function encodeEyeMessage(message: EyeHostMessage): Uint8Array {
  return encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify(hostFields(message)), 'utf8'))
}

function hostFields(m: EyeHostMessage): EyeHostMessage {
  switch (m.t) {
    case 'welcome':
      return { t: m.t, proto: m.proto }
    case 'ping':
      return { t: m.t }
    case 'eye.look': {
      const { ask, agent, lab, engine, kind, secs } = m
      return secs === undefined ? { t: m.t, ask, agent, lab, engine, kind } : { t: m.t, ask, agent, lab, engine, kind, secs }
    }
    case 'eye.close':
      return { t: m.t, ask: m.ask, why: m.why }
    case 'eye.queue':
      return { t: m.t, next: m.next.map(({ agent, lab }) => ({ agent, lab })) }
    case 'eye.show':
      return { t: m.t, agent: m.agent, text: m.text }
    default:
      throw new Error('not a message the host sends the Eye')
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true })
const SHA256 = /^[0-9a-f]{64}$/i
/** `hello`'s product and fw: short words, never a payload's worth of text. */
const HELLO_WORD_MAX = 32
/** A JPEG's width and height are 16-bit fields. */
const JPEG_SIDE_MAX = 0xffff
const U32_MAX = 2 ** 32 - 1

const isAsk = (v: unknown): v is string => typeof v === 'string' && EYE_ID.test(v)
const inRange = (v: unknown, min: number, max: number): v is number =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max
const isWord = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= HELLO_WORD_MAX
const isSha256 = (v: unknown): v is string => typeof v === 'string' && SHA256.test(v)
const isOneOf = <T extends string>(v: unknown, values: readonly T[]): v is T => values.includes(v as T)

/** The message an Eye's Json payload holds, or null for anything that is not exactly one of them, in bounds. */
export function readEyeMessage(payload: Uint8Array): EyeMessage | null {
  if (payload.length > CABLE_MAX_PAYLOAD) return null
  let value: unknown
  try {
    value = JSON.parse(utf8.decode(payload))
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const m = value as Record<string, unknown>
  switch (m.t) {
    case 'hello':
      // `caps` is the Eye's to grow; the host uses none of it, so it is not read.
      return isWord(m.product) && isWord(m.fw) && inRange(m.proto, 0, U32_MAX) && inRange(m.boot, 0, U32_MAX)
        ? { t: 'hello', product: m.product, fw: m.fw, proto: m.proto, boot: m.boot }
        : null
    case 'pong':
      return { t: 'pong' }
    case 'eye.frame.begin':
      return isAsk(m.ask) && inRange(m.bytes, 1, EYE_IMAGE_MAX_BYTES) && isSha256(m.sha256)
        && inRange(m.w, 1, JPEG_SIDE_MAX) && inRange(m.h, 1, JPEG_SIDE_MAX) && m.mime === 'image/jpeg'
        ? { t: 'eye.frame.begin', ask: m.ask, bytes: m.bytes, sha256: m.sha256.toLowerCase(), w: m.w, h: m.h, mime: m.mime }
        : null
    case 'eye.sound.begin':
      // Whole 16-bit samples only: an odd count cannot be the sound the format says.
      return isAsk(m.ask) && inRange(m.bytes, 2, EYE_LISTEN_S.max * EYE_PCM_BYTES_PER_S) && m.bytes % 2 === 0
        && m.rate === 16000 && m.bits === 16 && m.ch === 1
        ? { t: 'eye.sound.begin', ask: m.ask, bytes: m.bytes, rate: 16000, bits: 16, ch: 1 }
        : null
    case 'eye.frame.end':
      return isAsk(m.ask) ? { t: m.t, ask: m.ask } : null
    case 'eye.sound.end':
      return isAsk(m.ask) && isSha256(m.sha256) ? { t: m.t, ask: m.ask, sha256: m.sha256.toLowerCase() } : null
    case 'eye.fail':
      return isAsk(m.ask) && isOneOf(m.why, FAIL_WHYS) ? { t: 'eye.fail', ask: m.ask, why: m.why } : null
    case 'eye.state':
      return isOneOf(m.lens, ['clear', 'covered', 'unknown'] as const) && typeof m.aimed === 'boolean' && typeof m.on === 'boolean'
        ? { t: 'eye.state', lens: m.lens, aimed: m.aimed, on: m.on }
        : null
    default:
      return null
  }
}

/** The two marks the Eye's font draws beyond printable ASCII. */
const EYE_MARKS = new Set(['✓', '✗'])

/**
 * A line as the Eye shows it: printable ASCII, ✓ and ✗ kept, any other character (a whole emoji, a lone surrogate,
 * a control) one `?`, cut at 60. Null when empty. Reads at most 60 characters of `text`, however long it is.
 */
export function eyeText(text: string): string | null {
  if (text === '') return null
  let out = ''
  let count = 0
  for (const ch of text) {
    if (count === EYE_TEXT_MAX) break
    const code = ch.codePointAt(0)!
    out += (code >= 0x20 && code <= 0x7e) || EYE_MARKS.has(ch) ? ch : '?'
    count++
  }
  return out
}

const LISTEN_WORD = /^([1-9][0-9]?)s?$/

/** `listen`'s seconds, as `5` or `5s`, from 1 to 30; null for anything else. */
export function listenSeconds(word: string): number | null {
  const match = LISTEN_WORD.exec(word)
  if (!match) return null
  const secs = Number(match[1])
  return secs >= EYE_LISTEN_S.min && secs <= EYE_LISTEN_S.max ? secs : null
}
