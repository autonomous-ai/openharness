/**
 * Words put into a pattern stand there for themselves, and here alone is how. Only what a pattern takes for a sign of its own gets a "\" before it: with the `u` flag a "\" before anything else, as
 * the "-" of "north-side" or the "·" of "Stall·2", makes no pattern at all, and the whole turn broke (2027-01-02).
 */
export const literal = (words: string): string => words.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&')
/** The signs that names have: all that `plain` makes a blank of, but the blanks. Written out, as a class of all that is no letter took most of the time that a pattern of seven names takes to build. */
const SIGN = String.raw`[!-\/:-@\[-\x60{-©«-±´¶-¸»¿×÷\u2010-\u206f\u20a0-\u20cf\u2190-\u2bff\u3001-\u3004\u3008-\u3020\u3030\u30fb\ufe0f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\u{1f000}-\u{1faff}]`
/** Between the words of a name: a blank, or signs as in "Dove's" and "Crane 1.2", with a blank before them too, "Ferry (new)", and behind a "-". "Print. Shop" is no name: a sentence ends there.
 *  Each character fits one way alone: with two for the "-", the time doubled with each in a row of names, and Chief stood still (2027-01-02). */
const GAP = String.raw`(?:\s+(?:${SIGN}+\s*)?|${SIGN}+(?:(?<=-)\s+)?)`, OPENS = String.raw`[(\[{“"‘«$@#]*`, CLOSES = String.raw`[)\]}”"»+*#]*`
const wordsOf = (name: string): string[] => name.split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean)
const inARow = (words: string[]): string => words.map(literal).join(GAP)
/** A name, as it is written or as `plain` has it, wherever it stands with its signs: those in it, and those around it. Inside a longer one of [others] it is not that name: "Ribbon" in "PM-Ribbon", "Docs" in "Docs two".
 *  For a pattern with the `u` flag. */
export const literalName = (name: string, others: readonly string[] = []): string => {
  const own = wordsOf(name), within = own.length ? others.map(wordsOf).filter((one) => one.length > own.length) : []
  const sides = within.flatMap((one) => one.flatMap((_, at) => (own.every((word, n) => one[at + n]?.toLowerCase() === word.toLowerCase()) ? [{ before: one.slice(0, at), behind: one.slice(at + own.length) }] : [])))
  const before = sides.flatMap((one) => (one.before.length ? [`(?<!(?<![\\p{L}\\p{N}\\p{M}])${inARow(one.before)}${GAP})`] : [])), behind = sides.flatMap((one) => (one.behind.length ? [`(?!${GAP}${inARow(one.behind)}(?![\\p{L}\\p{N}\\p{M}]))`] : []))
  return `${before.join('')}${OPENS}${inARow(own) || literal(name)}${behind.join('')}${CLOSES}`
}
