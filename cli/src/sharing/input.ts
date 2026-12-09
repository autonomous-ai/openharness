import { TerminalBinaryKind } from '../lib/terminalBinary.js'

/** The frames that change the owner's terminal: a keystroke, a paste or an upload's chunk (`binary`), an upload's start
 *  and its cancel, a resize, a scroll. */
const INPUT = new Set(['binary', 'terminal_chunked_upload_begin', 'terminal_chunked_upload_cancel', 'terminal_resize',
  'terminal_scroll'])
/** The binary kinds a window sends up, as the owner's own remote panes do: keystrokes, a paste, and an image's or a
 *  file's upload chunks. A write guest pastes and drops files as the owner does (#5035). */
const INPUT_KINDS = new Set<number>([TerminalBinaryKind.input, TerminalBinaryKind.paste, TerminalBinaryKind.imagePaste,
  TerminalBinaryKind.pasteFile])

/** A binary frame crosses the guest path in pieces of at most this: base64 inside the sealed frame and base64 again
 *  around it, a piece is about 58 KiB, under the server's 64 KiB a message (backend observerWs.ts), which closes the
 *  guest past it. */
export const INPUT_PIECE_BYTES = 32 * 1024
/** A frame's pieces, at most: no frame is over 512 KiB, the backend's bound on a binary frame, which is the longest
 *  paste the owner's own remote panes send. */
export const INPUT_PIECES_MAX = 16

/**
 * Whether a guest's frame is input, which only a write invitation may send, inside `observer_input`. The owner's Share
 * and the guest's relay both ask this, so the two ends never disagree. Take control is an open with `takeover: true`;
 * an open with no `takeover` key is every open an older Desktop sends, and stays a read whatever the grant (#5035).
 */
export function inputFrame(type: string, payload: Record<string, unknown>): boolean {
  return INPUT.has(type) || (type === 'terminal_open' && payload.takeover === true)
}

/** Whether a window may send a binary frame of `kind` up: what the owner's local API takes from a window. */
export function inputKind(kind: number): boolean {
  return INPUT_KINDS.has(kind)
}

export interface InputPiece { bytes: Buffer; piece: number; pieces: number }

/** Piece `piece` of a binary frame cut into `pieces` (`binary` inside `observer_input`: `{ bytes, piece, pieces }`, the
 *  bytes in base64), or null for anything else. */
export function inputPiece(payload: Record<string, unknown>): InputPiece | null {
  const { bytes, piece, pieces } = payload
  if (typeof bytes !== 'string' || !Number.isSafeInteger(pieces) || !Number.isSafeInteger(piece)) return null
  const at = piece as number, of = pieces as number
  if (of > INPUT_PIECES_MAX || at < 0 || at >= of) return null
  const decoded = Buffer.from(bytes, 'base64')
  return decoded.length >= 1 && decoded.length <= INPUT_PIECE_BYTES ? { bytes: decoded, piece: at, pieces: of } : null
}
