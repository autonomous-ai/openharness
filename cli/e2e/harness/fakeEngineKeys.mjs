// How the fake engine (fakeEngine.mjs) reads its keys from stdin, which a terminal may cut anywhere between two reads.

/** Input as keys: a bracketed paste whole, an escape sequence, a lone Esc, or one character. */
export const KEY_TOKENS = /\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[0-9;]*[A-Za-z~]|\x1b|[\s\S]/g

/** An escape sequence a read ends inside of: Esc and `[` with no final byte yet, a paste's markers among them. */
const UNFINISHED = /\x1b\[[0-9;]*$/

/**
 * The reads of one stdin as whole keys: each call takes a read and gives the part of it that is whole now, keeping the
 * rest for the next. Held: an open paste (from its start marker on, until its end marker arrives) and an escape
 * sequence the read ends inside of. A paste read cut inside a marker was taken as keys before: a cut end marker left the
 * paste open and the Enter after it pasted, no turn; a cut start marker typed its tail as text. CI run 52241385701
 * (input-safety, a client that stops reading) sent a message that never became a turn, which a cut paste fits; the run
 * did not record where its read was cut. Any other key sent as a sequence (an arrow, Shift+Left) is cut the same way.
 * The price: Alt+[ (Esc and `[`, nothing after) waits for the next read.
 */
export function wholeKeys() {
  let held = ''
  let endedInEsc = false
  return (input) => {
    let text = held + input
    held = ''
    // A lone Esc ending a read is not held: a person's Esc is one read of one byte, and it counts at once. The price: a
    // sequence cut right after its first byte has that byte count as an Esc first, wherever it lands (a running turn
    // stops, a dialog declines, as it did before this helper); it is joined back here, so the paste or key stays whole.
    if (endedInEsc && /^\[[0-9;]*(?:[A-Za-z~]|$)/.test(text)) text = `\x1b${text}`
    const opened = text.lastIndexOf('\x1b[200~')
    const cut = opened >= 0 && !text.includes('\x1b[201~', opened) ? opened : text.match(UNFINISHED)?.index ?? -1
    if (cut >= 0) {
      held = text.slice(cut)
      text = text.slice(0, cut)
    }
    endedInEsc = !held && text.endsWith('\x1b')
    return text
  }
}
