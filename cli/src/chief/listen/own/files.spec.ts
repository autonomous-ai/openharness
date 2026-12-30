import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Files, type FileNews } from './files.js'

const NOW = Date.parse('2026-12-29T09:00:00.000Z')
let folder: string, path: string, files: Files, told: FileNews[], anew: string[], logged: string[]

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'listen-files-'))
  path = join(folder, 'shed.jsonl')
  told = []
  anew = []
  logged = []
  files = new Files({ told: (news) => told.push(news), anew: (key) => anew.push(key), log: (line) => logged.push(line), now: () => NOW })
})
afterEach(async () => {
  await files.close()
  rmSync(folder, { recursive: true, force: true })
})

/** A line of a conversation: made-up words, with its time, and as long as is asked. */
const line = (text: string, long = 0): string => `${JSON.stringify({ type: 'assistant', timestamp: new Date(NOW - 60_000).toISOString(), text, more: 'x'.repeat(long) })}\n`
const lines = (name: string, count: number, long = 0): string[] => Array.from({ length: count }, (_, i) => line(`${name} ${i}`, long))
const words = (): string[] => told.map((news) => (JSON.parse(news.line) as { text: string }).text)
const wordsOf = (all: string[]): string[] => all.map((one) => (JSON.parse(one) as { text: string }).text)
/** Waits for the file's news, never for a time. */
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 20 })

describe('a file that another takes the place of', () => {
  // Lines shorter and longer than what a file is known by, so that no line ends where one did before.
  for (const long of [0, 900]) {
    it(`is read from its start when the other is larger, with lines of ${long || 'few'} letters`, async () => {
      writeFileSync(path, lines('old', 20, long).join(''))
      await files.follow({ key: 'a', engine: 'claude', path })
      expect(words()).toEqual(wordsOf(lines('old', 20, long)))
      told.length = 0

      const other = lines('another shed', 60, long + 7)
      writeFileSync(`${path}.tmp`, other.join(''))
      renameSync(`${path}.tmp`, path)
      await until(() => expect(words().at(-1)).toBe('another shed 59'))
      expect(words()).toEqual(wordsOf(other))
      expect(anew).toEqual(['a'])
    })

    it(`is read from its start when it is written anew, larger, in the same place, with lines of ${long || 'few'} letters`, async () => {
      // Its first lines stay as they were: what a file begins with does not tell that the rest is another.
      const first = lines('first', 12, long), old = [...first, ...lines('old', 20, long)]
      writeFileSync(path, old.join(''))
      await files.follow({ key: 'a', engine: 'claude', path })
      told.length = 0

      const other = [...first, ...lines('written anew', 60, long + 7)]
      writeFileSync(path, other.join(''))
      await until(() => expect(words().at(-1)).toBe('written anew 59'))
      expect(words()).toEqual(wordsOf(other))
      expect(anew).toEqual(['a'])
    })
  }
})
