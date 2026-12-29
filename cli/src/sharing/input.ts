import { TerminalBinaryKind } from '../lib/terminalBinary.js'
import { CHAT_SEND } from './protocol.js'

/** The frames that change the owner's terminal: a keystroke, a paste or an upload's chunk (`binary`), an upload's start
 *  and its cancel, a resize, a scroll; and a message sent in a shared agent's Chat, which types into the same agent. */
const INPUT = new Set(['binary', 'terminal_chunked_upload_begin', 'terminal_chunked_upload_cancel', 'terminal_resize',
  'terminal_scroll', CHAT_SEND])
/** The binary kinds a window sends up, as the owner's own remote panes do: keystrokes, a paste, and an image's or a
 *  file's upload chunks, and what its app puts in the box itself (#6217). A write guest pastes and drops files as the
 *  owner does (#5035). */
const INPUT_KINDS = new Set<number>([TerminalBinaryKind.input, TerminalBinaryKind.paste, TerminalBinaryKind.imagePaste,
  TerminalBinaryKind.pasteFile, TerminalBinaryKind.appPaste, TerminalBinaryKind.appInput])

/** A binary frame, at most: the backend's bound on one, which is the longest paste the owner's own remote panes send. */
export const INPUT_FRAME_MAX_BYTES = 512 * 1024
/**
 * A binary frame crosses the guest path in pieces of at most this: 32 KiB and room for the frame's header (12 + 24
 * bytes, and a tab's 1 + 128), so an upload's 256 KiB chunk leaves as 8 messages, not 9. Under the server's 64 KiB a
 * message (backend observerWs.ts), which closes the guest past it: 32,832 bytes are 43,776 in base64, 43,839 in the
 * inner frame (`{"type":"binary","payload":{"bytes":"…","piece":15,"pieces":16}}`), 43,855 sealed with its 16-byte
 * tag, 58,476 in base64 again, and 58,566 in `observer_input` with the largest counter, 6,970 under 65,536.
 */
export const INPUT_PIECE_BYTES = 32 * 1024 + 64
/** A frame's pieces, at most: 512 KiB in pieces of this size. Sixteen of them could carry 1 KiB more, so the frame's own
 *  bound is checked too. */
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

/** A Chat message's JSON, at most: well under the server's 64 KiB a guest message once sealed and in base64, so a send
 *  goes in one frame. The guest's computer and the owner's both check it, so a forged one past the relay is refused too. */
export const CHAT_SEND_MAX_BYTES = 32 * 1024

/** What is wrong with a Chat message's `content`: `INVALID` unless it is a string with something besides whitespace,
 *  `TOO_LARGE` when its JSON (quotes and escapes included) is over CHAT_SEND_MAX_BYTES in UTF-8, or null when it fits. */
export function chatContentError(value: unknown): 'INVALID' | 'TOO_LARGE' | null {
  if (typeof value !== 'string' || !value.trim()) return 'INVALID'
  return Buffer.byteLength(JSON.stringify(value), 'utf8') > CHAT_SEND_MAX_BYTES ? 'TOO_LARGE' : null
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
