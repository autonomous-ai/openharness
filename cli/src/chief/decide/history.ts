/** One choice per account. A key alone was made even for people who never learned anything. */
import { Book, type Line } from '../shared/book.js'
import { plain, type Tongue } from '../brain/heard.js'

export interface History {
  get(): boolean
  set(on: boolean): void
  shared(): void
  accepted(): void
  follow(changed: (on: boolean) => void): () => void
}

export function openHistory(book: Book): History {
  // Mode, the training key and the decisions each have their own reader of these lines.
  let file: Book | undefined, latest: Line | undefined, trained = false, learned = false, on = false, invalid = false
  const followers = new Set<(on: boolean) => void>()
  const shared = (): void => {
    const before = on
    on = false
    try {
      file ??= new Book(book.folder)
      file.news('settings', (line) => {
        if (line.trained === true) trained = true
        if (!('history' in line)) return
        if (typeof line.history !== 'boolean') invalid = true
        if (!latest || line.w > latest.w || (line.w === latest.w && line.on > latest.on)) latest = line
      })
      if (!latest && !learned && !trained) {
        file.news('decisions', (line) => {
          if (typeof line.id !== 'string' || typeof line.question !== 'string' || !Array.isArray(line.options)) {
            invalid = true
            return
          }
          if (line.imported === true || line.by === 'own' || line.enough === true) learned = true
        })
      }
      if (!invalid && !file.incomplete('settings') && (latest || !file.incomplete('decisions'))) {
        on = latest ? latest.history === true : learned || trained
      }
    } catch {
      // Without a readable choice no history may leave. Re-read from the beginning next time.
      file = latest = undefined
      learned = trained = invalid = false
    }
    if (before !== on) for (const changed of followers) changed(on)
  }
  shared()
  return {
    get: () => on,
    accepted() {
      // Evidence of an upload is never a new choice. A concurrent opt-out must still win.
      shared()
      if (on && !trained) {
        book.write('settings', { trained: true })
        trained = true
      }
    },
    set(history) {
      shared()
      if (latest?.history !== history) book.write('settings', { history }, latest?.w)
      shared()
    },
    shared,
    follow(changed) {
      followers.add(changed)
      return () => { followers.delete(changed) }
    },
  }
}

/** A request about the history of this talk says nothing about learning from other sessions. */
export function asksHistory(words: string): boolean | undefined {
  const said = plain(words).replace(/^chief /u, '').replace(/ (?:please|nhé|đi|nha|chief)$/u, '')
  if (/^(?:learn from my old sessions|học từ phiên cũ)$/u.test(said)) return true
  if (/^(?:stop learning from my old sessions|(?:don t|do not) learn from my old sessions|(?:đừng|ngừng|thôi|không) học từ phiên cũ)$/u.test(said)) return false
  return undefined
}

export const HISTORY_ASKED: Record<Tongue, string> = {
  en: 'May I read your old sessions and send your decisions to the server that learns from them?',
  vi: 'Chief đọc các phiên cũ và gửi quyết định đến máy chủ để học nhé?',
}
