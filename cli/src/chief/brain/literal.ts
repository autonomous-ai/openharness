/**
 * Words put into a pattern stand there for themselves, and here alone is how. Only what a pattern takes for a sign of its own gets a "\" before it: with the `u` flag a "\" before anything else, as
 * the "-" of "north-side" or the "·" of "Stall·2", makes no pattern at all, and the whole turn broke (2027-01-02).
 */
export const literal = (words: string): string => words.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&')
/** A name of more words, which may be written or heard with "-" between them. */
export const literalName = (name: string): string => name.split(' ').map(literal).join(String.raw`[\s\-]+`)
