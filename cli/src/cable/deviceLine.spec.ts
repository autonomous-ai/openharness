import { describe, expect, it } from 'vitest'

import { KnownLine } from '../lib/knownLine.js'
import { DEVICE_LINES, DeviceLine, shownLine } from './deviceLine.js'

// One long, odd outside message: a provider's words with markup and a stack trace (#5352).
const OUTSIDE = 'PROVIDER-WORDS-5352 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/stt/handler.js:42:13)\n'
  .repeat(30).slice(0, 2000)
const FALLBACK = 'Voice failed. Try again.'

describe('the known lines (#5352)', () => {
  // Every kind's words, as the device has always shown them: a kind is its line, so no caller writes one.
  it.each([
    ['signed_out', 'Sign in on your computer to use voice', new DeviceLine('signed_out')],
    ['sign_in', 'Sign in again on your computer to use voice', new DeviceLine('sign_in')],
    ['upload_refused', 'Voice service rejected upload (403). Try again', new DeviceLine('upload_refused')],
    ['quota', 'Voice service busy. Try again shortly', new DeviceLine('quota')],
    ['voice_unavailable', 'Voice service unavailable. Try again', new DeviceLine('voice_unavailable')],
    ['stt_http', 'Transcription failed (HTTP 418)', new DeviceLine('stt_http', 418)],
    ['stt_failed', 'Transcription failed. Try again', new DeviceLine('stt_failed')],
    ['upload_timed_out', 'Voice upload timed out. Try again', new DeviceLine('upload_timed_out')],
    // A pane's app with a setting only the person can change (#5345): a host names the kind, never the words.
    ['rex_remote_control', 'Rex: turn on Remote Control', new DeviceLine('rex_remote_control')],
  ])('%s', (kind, line, known) => {
    expect(known.kind).toBe(kind)
    expect(known.message).toBe(line)
  })

  it('the table names every kind, and nothing else', () => {
    expect(Object.keys(DEVICE_LINES).sort()).toEqual(['quota', 'rex_remote_control', 'sign_in', 'signed_out', 'stt_failed',
      'stt_http', 'upload_refused', 'upload_timed_out', 'voice_unavailable'])
  })
})

describe('the line a device catch-all shows (#5352)', () => {
  it('a known line shows its own words and kind', () => {
    const known = new DeviceLine('quota')
    expect(known).toBeInstanceOf(Error)
    expect(known).toBeInstanceOf(KnownLine)
    expect(known.name).toBe('DeviceLine')
    expect(shownLine(known, FALLBACK)).toEqual({ line: 'Voice service busy. Try again shortly', kind: 'quota' })
  })

  it.each([
    ['an Error', new Error(OUTSIDE), 'Error'],
    ['a TypeError', new TypeError(OUTSIDE), 'TypeError'],
    ['an abort', new DOMException(OUTSIDE, 'AbortError'), 'AbortError'],
    ['a coded error', Object.assign(new Error(OUTSIDE), { code: 'ECONNRESET' }), 'ECONNRESET'],
    ['a string', OUTSIDE, 'string'],
    ['undefined', undefined, 'undefined'],
  ])('anything else shows the fallback and its kind, never its words: %s', (_name, thrown, kind) => {
    const shown = shownLine(thrown, FALLBACK)
    expect(shown).toEqual({ line: FALLBACK, kind })
    expect(JSON.stringify(shown)).not.toContain('PROVIDER-WORDS-5352')
  })

  it('an error that only says it is a known line is not one', () => {
    const posing = Object.assign(new Error(OUTSIDE), { name: 'DeviceLine', kind: 'quota' })
    const shown = shownLine(posing, 'X')
    expect(shown.line).toBe('X')
    expect(JSON.stringify(shown)).not.toContain('PROVIDER-WORDS-5352')
  })
})
