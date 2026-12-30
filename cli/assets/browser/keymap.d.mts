/** keymap.mjs: the letters Xvnc gets on keycodes of their own, and their loader. */
export const LETTERS: string[][]
export const ALLOWED: Set<string>
export const CHROME_PLACES: Set<number>
export function withLetters(dump: string): { keymap: string; placed: number; needed: number }
export function loadLetters(run?: (args: string[], input?: string) => string, log?: (line: string) => void): void
