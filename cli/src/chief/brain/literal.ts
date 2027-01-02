/**
 * Words put into a pattern stand there for themselves, and here alone is how. Only what a pattern takes for a sign of its own gets a "\" before it: with the `u` flag a "\" before anything else, as
 * the "-" of "north-side" or the "·" of "Stall·2", makes no pattern at all, and the whole turn broke (2027-01-02).
 */
export const literal = (words: string): string => words.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&')
/** Between the words of a name: a space or "-", or a sign of its own as in "Dove's" and "Crane 1.2", also with a space before or behind it: "Ferry (new)", "Kite & Co". What ends a sentence, right behind a word and with a space behind it, is none. */
const GAP = String.raw`(?:[\s\-]+|[^\s\p{L}\p{N}\p{M}]+|\s+[^\s\p{L}\p{N}\p{M}]+\s*)`, OPENS = String.raw`[(\[{“"‘«$@#]*`, CLOSES = String.raw`[)\]}”"»+*#]*`
/** A name, as it is written or as `plain` has it, wherever it stands with its signs: those in it, and those around it. For a pattern with the `u` flag. */
export const literalName = (name: string): string => `${OPENS}${name.split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean).map(literal).join(GAP) || literal(name)}${CLOSES}`
