/** The key of a person's own model: theirs alone, and one on all of their computers. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book, empty } from '../shared/book.js'
import { openOwnKey } from './key.js'
import { openMode } from './mode.js'

let folders: string[]
const folder = (): string => { const made = mkdtempSync(join(tmpdir(), 'chief-key-')); folders.push(made); return made }
const share = (from: Book, to: Book): void => { to.take({ ...empty(), settings: from.after(to.have(), 1_000_000).lines.settings }, to.have()) }
const kept = (at: string): unknown[] => readFileSync(join(at, 'settings.jsonl'), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { own?: string }).own).filter(Boolean)
beforeEach(() => { folders = [] })
afterEach(() => { for (const one of folders) rmSync(one, { recursive: true, force: true }) })

it('is made by chance as it is first needed, and is the same from then on, after a restart too', () => {
  const its = folder(), key = openOwnKey(new Book(its)), first = key()
  // As the server takes one (training/serve.py).
  expect(first).toMatch(/^[\w-]{43}$/)
  expect([key(), openOwnKey(new Book(its))(), kept(its)]).toEqual([first, first, [first]])
})

it('is another for everybody, whoever they have the relay\'s key from', () => {
  expect(openOwnKey(new Book(folder()))()).not.toBe(openOwnKey(new Book(folder()))())
})

it('is one on every computer of theirs', () => {
  const [here, there] = [new Book(folder()), new Book(folder())], mine = openOwnKey(here)()
  share(here, there)
  expect(openOwnKey(there)()).toBe(mine)
})

it('was made at two computers before they met: both go by the first', () => {
  let at = Date.parse('2026-12-30T05:00:00Z')
  const clock = (): number => at, [here, there] = [new Book(folder(), clock), new Book(folder(), clock)], [mine, theirs] = [openOwnKey(here), openOwnKey(there)], first = mine()
  at += 60_000
  expect(theirs()).not.toBe(first)
  share(there, here); share(here, there)
  expect([mine(), theirs()]).toEqual([first, first])
})

it('takes nothing from the mode, which is told in the same file, and is no matter of it', () => {
  const [here, there] = [new Book(folder()), new Book(folder())], [modes, key] = [openMode(here), openOwnKey(here)], its = openOwnKey(there)()
  openMode(there).set('ask')
  share(there, here)
  expect(key()).toBe(its)
  modes.shared()
  expect(modes.get()).toBe('ask')
})

it('is none that somebody wrote there as something else', () => {
  const its = folder(), book = new Book(its)
  for (const own of ['', 'short', `${'a'.repeat(42)} `, 7, null]) book.write('settings', { own })
  expect(openOwnKey(book)()).toMatch(/^[\w-]{43}$/)
})
