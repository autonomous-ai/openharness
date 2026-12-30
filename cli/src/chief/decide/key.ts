/**
 * The key that opens the model of the person's own at its server (devices/harness-pro/training/serve.py), and nobody else's. It is made by chance, once, and
 * is a line of `settings.jsonl`, which the person's own computers share and nobody else sees: the same on each of them, and nobody has to give or type
 * one. The relay's key says nothing of whose model it is, as several people may have the same.
 */
import { randomBytes } from 'node:crypto'
import { Book, OWN_KEY, type Line } from '../shared/book.js'

/** Theirs, made where there is none yet. */
export function openOwnKey(book: Book): () => string {
  let is: { key: string; w: string; on: string } | undefined
  // Two computers that made one before they met go by the first. Read beside the mode, as a Book gives each line to one reader alone.
  const file = new Book(book.folder, undefined, (_kind, { own, w, on }: Line) => {
    if (typeof own === 'string' && OWN_KEY.test(own) && (!is || w < is.w || (w === is.w && on < is.on))) is = { key: own, w, on }
  })
  const read = (): string | undefined => {
    file.news('settings', () => {})
    return is?.key
  }
  return () => {
    if (!read()) book.write('settings', { own: randomBytes(32).toString('base64url') })
    return read()!
  }
}
