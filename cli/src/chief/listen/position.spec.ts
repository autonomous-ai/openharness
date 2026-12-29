import { describe, expect, it } from 'vitest'
import type { Said } from './history.js'
import type { KeptLine } from './kept.js'
import { holds, newAfter } from './position.js'

const said = (words: string): Said[] => words.split(' ').map((text) => ({ from: 'agent', text }))
const kept = (words: string): KeptLine[] => said(words).map(({ from, text }, i) => ({ n: i + 1, at: '', from, text }))
/** What of [history] is new after [known]; null where they do not meet. */
const fresh = (known: string, history: string, isWhole = false): string | null => {
  const at = newAfter(kept(known), said(history), isWhole)
  return at === null ? null : said(history).slice(at).map(({ text }) => text).join(' ')
}

describe('a place found by the words alone', () => {
  it('is after the last of them', () => {
    expect(fresh('a b c d', 'b c d e f')).toBe('e f')
    expect(fresh('a b c d', 'a b c d')).toBe('')
    expect(fresh('a b c d e f g h i j', 'x c d e f g h i j k')).toBe('k')
  })

  it('is the right one among words said again and again', () => {
    expect(fresh('x go ok', 'x go ok go ok')).toBe('go ok')
    expect(fresh('go ok go ok', 'x go ok go ok go ok', true)).toBe('')
    expect(fresh('x go ok go ok', 'x go ok go ok go ok')).toBe('go ok')
  })

  it('is not known by one or two words where more may come before', () => {
    expect(fresh('a b go', 'go c')).toBeNull()
    expect(fresh('go', 'go c')).toBeNull()
    expect(fresh('go', 'go c', true)).toBe('c')
  })

  it('is found behind a last word that was written on since', () => {
    expect(fresh('a b c d half', 'a b c d half-done e')).toBe('half-done e')
  })

  it('is nowhere in another conversation', () => {
    expect(fresh('a b c d', 'x y z', true)).toBeNull()
    expect(fresh('a b c d', 'c x d y', true)).toBeNull()
  })

  it('takes the same words of another author for others', () => {
    expect(newAfter([{ n: 1, at: '', from: 'person', text: 'a' }], said('a b'), true)).toBeNull()
  })
})

it('knows a turn it has a mark in by how much of it was taken, and what the last of that was', () => {
  const mark = { session: 's', cursor: 'c', taken: 2 }
  expect(holds(mark, said('a b c'), kept('x a b'))).toBe(true)
  expect(holds(mark, said('a z c'), kept('x a b'))).toBe(false)
  expect(holds(mark, said('a'), kept('x a b'))).toBe(false)
  expect(holds({ ...mark, taken: 0 }, said('a'), kept('x'))).toBe(true)
})
