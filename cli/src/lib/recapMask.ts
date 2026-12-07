/**
 * A stored turn's recap, body and full text are kept as the agent wrote them and masked when read back. Each was cut
 * where it was made, so a key split at that cut no longer matches any shape: the run at the cut is dropped by `maskCut`,
 * which each field gets only when its own cut marker shows it was cut there. Read a stored turn through it once.
 */
import { BODY_MAX_CHARS, RECAP_MAX_CHARS } from './deviceRecap.js'
import { maskSecrets } from './secretMask.js'
import { maskCut } from './secretMaskCut.js'

/**
 * The cap on ONE stored final answer, in bytes of UTF-8.
 *
 * Not a taste judgement — it is arithmetic against the narrowest transport that carries this. The
 * Autonomous device link opens its socket with `maxPayload: 65536` (lib/autonomous-device/direct.ts),
 * a `recap` may ask for five turns at once, and every payload is sealed and base64'd on the way out
 * (wrapPayload → roughly +37%). Five of these is 40 KiB, which lands near 55 KiB on the wire and still
 * fits. Raising it without redoing that multiplication is how frames start disappearing with no error
 * anywhere: an oversized one is dropped by the socket, not rejected by anything that logs.
 */
export const FULL_TEXT_MAX_BYTES = 8192

const ELLIPSIS = '…'
const LINE_MORE = ' +'

/** A stored full text; commander's byte cut leaves `max - 3` to `max` bytes ending in `…`, a shorter one was not cut. */
export function maskFullText(text: string): string {
  const tail = text.endsWith(ELLIPSIS) && Buffer.byteLength(text) >= FULL_TEXT_MAX_BYTES - 3
  return maskCut(text, { tail }).text
}

/**
 * Whether the recap writer's cut (`clip`, lib/deviceRecap.ts) fell inside [kept]'s last run: it cuts at the last space
 * of its budget unless that space is in the first 60% of [max], so a kept text with a space past there ends in a whole
 * word.
 */
function cutInRun(kept: string, max: number): boolean {
  return kept.lastIndexOf(' ') <= max * 0.6
}

/** A stored body (`deriveTurnBody`'s cut ends it in `…`). */
export function maskRecapText(text: string): string {
  return maskCut(text, { tail: text.endsWith(ELLIPSIS) && cutInRun(text, BODY_MAX_CHARS) }).text
}

/**
 * A stored headline (`deriveTurnSummary`'s cut ends it in ` +`, which is no part of the run it cut). One that was one run
 * cut inside it (a long URL) keeps nothing, and comes back empty rather than as ` +` alone: a dial's read (FleetRouter)
 * then makes one from the body, as for any short headline (extendShortRecap); the Wi-Fi device's list shows none.
 */
export function maskRecapLine(recap: string): string {
  if (!recap.endsWith(LINE_MORE)) return maskSecrets(recap).text
  const kept = recap.slice(0, -LINE_MORE.length)
  const masked = maskCut(kept, { tail: cutInRun(kept, RECAP_MAX_CHARS) }).text
  return masked && masked + LINE_MORE
}

/** [turn] with each stored field it has masked by its own cut; the person's `ask` and every other field untouched. */
export function maskStoredTurn<T extends { recap?: string; text?: string; fullText?: string }>(turn: T): T {
  const masked = { ...turn }
  if (turn.recap !== undefined) masked.recap = maskRecapLine(turn.recap)
  if (turn.text !== undefined) masked.text = maskRecapText(turn.text)
  if (turn.fullText !== undefined) masked.fullText = maskFullText(turn.fullText)
  return masked
}
