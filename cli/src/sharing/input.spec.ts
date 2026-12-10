import { describe, expect, it } from 'vitest'
import { TerminalBinaryKind } from '../lib/terminalBinary.js'
import { inputFrame, inputKind, inputPiece } from './input.js'

describe('input frames', () => {
  it('tells input frames from the rest', () => {
    const input: Array<[string, Record<string, unknown>]> = [['binary', {}], ['terminal_resize', {}], ['terminal_scroll', {}],
      ['terminal_open', { takeover: true }]]
    for (const [type, payload] of input) expect(inputFrame(type, payload), type).toBe(true)
    // An open with no takeover key is every open an older Desktop sends: a read, whatever the grant.
    const rest: Array<[string, Record<string, unknown>]> = [['terminal_open', {}], ['terminal_open', { takeover: false }],
      ['terminal_open', { takeover: 'true' }], ['terminal_ack', {}], ['observer_comment_post', {}]]
    for (const [type, payload] of rest) expect(inputFrame(type, payload), `${type} ${JSON.stringify(payload)}`).toBe(false)
  })

  // A guest pastes and drops files as the owner does (#5035): an upload's start and cancel are input, and a binary
  // frame crosses the guest path in pieces of at most 32 KiB and 64 bytes, at most 16 of them.
  it('classifies uploads and pieces as input', () => {
    for (const type of ['terminal_chunked_upload_begin', 'terminal_chunked_upload_cancel']) expect(inputFrame(type, {}), type).toBe(true)

    const base64 = (length: number) => Buffer.alloc(length, 'x').toString('base64')
    expect(inputPiece({ bytes: base64(1), piece: 0, pieces: 1 })).toEqual({ bytes: Buffer.from('x'), piece: 0, pieces: 1 })
    expect(inputPiece({ bytes: base64(32 * 1024 + 64), piece: 15, pieces: 16 }))
      .toEqual({ bytes: Buffer.alloc(32 * 1024 + 64, 'x'), piece: 15, pieces: 16 })
    const rest: Array<Record<string, unknown>> = [
      { bytes: base64(1), piece: 0, pieces: 17 }, { bytes: base64(1), piece: 0, pieces: 0 },
      { bytes: base64(1), piece: 1, pieces: 1 }, { bytes: base64(1), piece: -1, pieces: 2 },
      { bytes: base64(1), piece: 0.5, pieces: 2 }, { bytes: base64(1), piece: '0', pieces: 1 }, { bytes: base64(1), piece: 0, pieces: '1' },
      { bytes: base64(1), pieces: 1 }, { bytes: base64(1), piece: 0 },
      { bytes: '', piece: 0, pieces: 1 }, { bytes: '!!!!', piece: 0, pieces: 1 }, { bytes: base64(32 * 1024 + 65), piece: 0, pieces: 1 },
      { bytes: [1], piece: 0, pieces: 1 }, { piece: 0, pieces: 1 },
    ]
    for (const payload of rest) expect(inputPiece(payload), JSON.stringify(payload).slice(0, 60)).toBeNull()

    // What a window sends up: keystrokes, a paste, an image's and a file's upload chunks.
    for (const kind of [TerminalBinaryKind.input, TerminalBinaryKind.paste, TerminalBinaryKind.imagePaste, TerminalBinaryKind.pasteFile]) {
      expect(inputKind(kind), `kind ${kind}`).toBe(true)
    }
    for (const kind of [0, TerminalBinaryKind.output, TerminalBinaryKind.keyframe, TerminalBinaryKind.sync, TerminalBinaryKind.browser, 9]) {
      expect(inputKind(kind), `kind ${kind}`).toBe(false)
    }
  })
})
