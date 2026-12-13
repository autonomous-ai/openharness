/**
 * A sent file's name (docs/plans/2026-12-09-send-file-design.md, "Name cleaning"): one function, run by the sender
 * and again by the receiver, which never trusts the sender's. The name becomes a file in the received folder, so it is
 * never a path, never a name Windows keeps for a device, and carries no character Windows refuses in a name or that
 * could redraw a terminal or pass one name for another. Imports nothing: the CLI, the service and the received folder
 * all load it.
 */

/** The bytes of UTF-8 a name keeps, and of an extension kept through a cut. */
const NAME_BYTES = 200
const EXTENSION_BYTES = 20

/** How the received folder names a file still arriving (fileReceive.ts): it reads a name ending so as a transfer never
 *  ended, and sweeps it within the hour, so no cleaned name ends so. */
export const PART = '.part'

/** Microsoft's reserved device names, with or without an extension, in any case. */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/iu

/** The name without the dots and spaces it ends with, which Windows drops. A loop, not `/[. ]+$/`: that regex is
 *  quadratic on a long run of spaces before another character, and the name is another machine's word. */
function trimEnd(name: string, chars: string): string {
  let end = name.length
  while (end > 0 && chars.includes(name[end - 1]!)) end--
  return name.slice(0, end)
}

/** The name cut to `max` bytes of UTF-8 by whole code points, keeping its extension (from its last dot, not a leading
 *  one) when that is at most `EXTENSION_BYTES`. */
function cut(name: string, max: number): string {
  if (Buffer.byteLength(name) <= max) return name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && Buffer.byteLength(name.slice(dot)) <= EXTENSION_BYTES ? name.slice(dot) : ''
  let room = max - Buffer.byteLength(extension), kept = ''
  for (const char of extension ? name.slice(0, dot) : name) {
    room -= Buffer.byteLength(char)
    if (room < 0) break
    kept += char
  }
  return kept + extension
}

const reserved = (name: string): boolean => RESERVED.test(trimEnd(name.split('.', 1)[0]!, ' '))

/** A file name safe to write on any platform, and the same once cleaned again. */
export function cleanFileName(name: string): string {
  const last = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
  // What Windows refuses in a name (`:` a drive or a stream too): a Mac's `what?.txt` would never open there.
  const clean = trimEnd(cut(trimEnd(last.replace(/[<>:"|?*\p{Cc}\p{Cf}]/gu, '_'), '. '), NAME_BYTES), '. ') || '_'
  // Checked after the cut, which can end a name at a reserved word (`CON`, spaces, then the rest cut off), and the
  // `_` cut in again so the name stays within its bytes.
  const named = reserved(clean) ? trimEnd(cut(`_${clean}`, NAME_BYTES), '. ') : clean
  // Last, since either cut can leave a `.part` ending. Its dot becomes `_`, rather than a `_` added after it: the same
  // bytes, so no third cut, which could end the name at a reserved word as above.
  return named.endsWith(PART) ? `${named.slice(0, -PART.length)}_part` : named
}
