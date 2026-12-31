import { KnownLine, type KnownLines } from '../lib/knownLine.js'

export { shownLine } from '../lib/knownLine.js'

/** The fixed token a known line is logged by. */
export type DeviceLineKind = 'signed_out' | 'sign_in' | 'upload_refused' | 'quota' | 'voice_limit'
  | 'voice_unavailable' | 'stt_http' | 'stt_failed' | 'upload_timed_out'

/** Every known line, by kind: the one place a device line's words are written (code over prompts, #5352). A toast's
 *  words are cable/toastLine.ts's (#5364). */
export const DEVICE_LINES: KnownLines<DeviceLineKind> = {
  signed_out: 'Sign in on your computer to use voice',
  sign_in: 'Sign in again on your computer to use voice',
  upload_refused: 'Voice service rejected upload (403). Try again',
  quota: 'Voice service busy. Try again shortly',
  voice_limit: 'Daily voice limit reached',
  voice_unavailable: 'Voice service unavailable. Try again',
  stt_http: 'Transcription failed (HTTP {status})',
  stt_failed: 'Transcription failed. Try again',
  upload_timed_out: 'Voice upload timed out. Try again',
}

/** The device area's known line (lib/knownLine.ts): the only error whose words a device catch-all sends, as a
 *  backend's or provider's message reached the dial and the Pro as it came, through catch-alls that sent any error's
 *  message (#5352, #5366). */
export class DeviceLine extends KnownLine<DeviceLineKind> {
  constructor(kind: 'stt_http', status: number)
  constructor(kind: Exclude<DeviceLineKind, 'stt_http'>)
  constructor(kind: DeviceLineKind, status?: number) {
    super(DEVICE_LINES, kind, { status })
    this.name = 'DeviceLine'
  }
}

/** The day of voice is used up. [until]: when it is new, where the backend says so (`resetAt`), a day ahead at most. */
export class VoiceLimit extends DeviceLine {
  readonly until?: number
  constructor(resetAt?: unknown, now = Date.now()) {
    super('voice_limit')
    const at = typeof resetAt === 'string' ? Date.parse(resetAt) : NaN
    if (at > now && at <= now + 25 * 3_600_000) this.until = at
  }
}
