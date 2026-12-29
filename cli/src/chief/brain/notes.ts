/** Chief's two files of words, each at most 8 KB: `page.md`, what matters now, Think's; `rules.md`, how the person wants
 *  things done, in their words, a line each. */
import type { Log } from '../types.js'

export const NOTE_BYTES = 8 * 1024

export interface Notes {
  page(): string
  /** Written whole. Throws past 8 KB. */
  writePage(text: string): void
  /** A line each, oldest first. */
  rules(): string[]
  addRule(words: string): void
  /** By its line, from 1. */
  dropRule(line: number): void
}

export async function openNotes(_options: { folder: string; log: Log }): Promise<Notes> {
  throw new Error('not built yet')
}
