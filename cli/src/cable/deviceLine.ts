import { errorKind } from '../lib/log.js'
import type { PaneLineKind } from './hosts/types.js'

/** The fixed token a known line is logged by. */
export type DeviceLineKind = 'signed_out' | 'sign_in' | 'upload_refused' | 'quota' | 'voice_unavailable'
  | 'stt_http' | 'stt_failed' | 'upload_timed_out' | PaneLineKind

/** Every known line, by kind: the one place a device line's words are written (code over prompts, #5352). */
export const DEVICE_LINES: Readonly<Record<DeviceLineKind, string>> = {
  signed_out: 'Sign in on your computer to use voice',
  sign_in: 'Sign in again on your computer to use voice',
  upload_refused: 'Voice service rejected upload (403). Try again',
  quota: 'Voice service busy. Try again shortly',
  voice_unavailable: 'Voice service unavailable. Try again',
  stt_http: 'Transcription failed',
  stt_failed: 'Transcription failed. Try again',
  upload_timed_out: 'Voice upload timed out. Try again',
  rex_remote_control: 'Rex: turn on Remote Control',
}

/** A line this daemon's own code wrote for a device: its kind's fixed words (with an HTTP status number at most), never
 *  text another program sent. The only error whose words a device catch-all sends: a backend's or provider's message
 *  reached the dial and the Pro as it came, through catch-alls that sent any error's message (#5352). */
export class DeviceLine extends Error {
  constructor(kind: 'stt_http', status: number)
  constructor(kind: Exclude<DeviceLineKind, 'stt_http'>)
  constructor(readonly kind: DeviceLineKind, status?: number) {
    super(kind === 'stt_http' ? `${DEVICE_LINES.stt_http} (HTTP ${status})` : DEVICE_LINES[kind])
    this.name = 'DeviceLine'
  }
}

/** What a device catch-all shows for [error], and the kind its log line names: a DeviceLine's own line and kind, else
 *  [fallback] and errorKind(error). Never the error's message, which may hold another program's words. Told by
 *  instanceof, never by a name or a field: any error can say it is a DeviceLine (#5352). */
export function shownLine(error: unknown, fallback: string): { line: string; kind: string } {
  if (error instanceof DeviceLine) return { line: error.message, kind: error.kind }
  return { line: fallback, kind: errorKind(error) }
}
