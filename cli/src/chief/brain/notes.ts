/** Chief's two files of words, each at most 8 KB: `page.md`, what matters now, Think's (brain/page.ts); `rules.md`, how
 *  the person wants things done, in their words, a line each. */
import { join } from 'node:path'
import { atomicWriteFile, readState } from '../../lib/secureState.js'
import { redact } from '../listen/redact.js'
import type { Log } from '../types.js'

export const NOTE_BYTES = 8 * 1024

export interface Notes {
  page(): string
  /** Written whole. Throws past 8 KB. */
  writePage(text: string): void
  /** Oldest first. */
  rules(): string[]
  /** False when it is there already, or there is no room for it. */
  addRule(words: string): boolean
  /** By its number, from 1. The rule it was, if there was one. */
  dropRule(number: number): string | undefined
}

export async function openNotes({ folder, log }: { folder: string; log: Log }): Promise<Notes> {
  const read = (file: string): string => {
    const found = readState(join(folder, file), 'cache', (text) => text)
    if (found.state === 'unreadable') log(`notes: ${file === 'page.md' ? 'the page' : 'the rules'} could not be read and start empty`)
    return found.state === 'ok' ? found.value : ''
  }
  const write = (file: string, text: string): void => { atomicWriteFile(join(folder, file), text, 'cache') }
  let page = read('page.md')
  // The person may write in it themselves: a line is a rule, with or without its dash.
  let rules = read('rules.md').split('\n').map((line) => line.replace(/^\s*[-*]\s*/, '').trim()).filter((line) => line && !line.startsWith('#'))
  const text = (of: string[]): string => of.map((rule) => `- ${rule}\n`).join('')

  return {
    page: () => page,
    writePage(next) {
      const kept = redact(next)
      if (Buffer.byteLength(kept) > NOTE_BYTES) throw new Error('the page is too long')
      write('page.md', kept)
      page = kept
    },
    rules: () => [...rules],
    addRule(words) {
      const rule = redact(words.replace(/\s+/g, ' ').trim())
      const next = [...rules, rule]
      if (!rule || rules.some((one) => one.toLowerCase() === rule.toLowerCase()) || Buffer.byteLength(text(next)) > NOTE_BYTES) return false
      write('rules.md', text(next))
      rules = next
      return true
    },
    dropRule(number) {
      const gone = rules[number - 1]
      if (gone === undefined) return undefined
      const next = rules.filter((_, index) => index !== number - 1)
      write('rules.md', text(next))
      rules = next
      return gone
    },
  }
}
