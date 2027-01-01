import { describe, expect, it } from 'vitest'
import { isWithAnother } from './anew.js'

describe('what an open question asks for is with another agent only where that very thing went there', () => {
  const went = (words: string) => ({ past: [{ t: 't', sent: [{ ok: true, went: words }] }] })
  const DELETE = { id: 'd', question: 'Delete them?', options: ['Delete the forty doubles.', 'Keep the doubles.'], yes: 0 }
  it.each([
    [DELETE, 'Delete the forty doubles.', true],
    [{ id: 'd', question: 'Make the buttons round?', options: ['Yes', 'No'], yes: 0 }, 'Make the buttons round.', true],
    [{ id: 'd', question: 'Delete them?', options: ['Keep the doubles.', 'Delete the forty doubles.'], yes: 1 }, 'Delete the forty doubles.', true],
    [{ id: 'd', question: 'Delete them?', options: ['Keep the doubles.', 'Delete the forty doubles.'], yes: 1 }, 'Keep the doubles.', false],
    // The same verb, and another thing: the yes was swallowed (2027-01-01).
    [DELETE, 'Delete the old drafts.', false],
    [{ id: 'd', question: 'Pay them?', options: ['Yes', 'No'], yes: 0 }, 'Pay the printer.', false],
    [{ id: 'd', question: 'Xóa nhé?', options: ['Có, xóa đi', 'Không'], yes: 0 }, 'Xóa mấy bản nháp cũ.', false],
    // Asked about it, and given nothing.
    [DELETE, 'How to delete the forty doubles.', false],
    [DELETE, 'Whether to delete the forty doubles.', false],
    [DELETE, 'Can you delete the forty doubles later?', false],
    [{ id: 'd', question: 'Xoá nhé?', options: ['Xoá bốn mươi dòng trùng.', 'Giữ'], yes: 0 }, 'Làm sao xoá bốn mươi dòng trùng.', false],
  ])('%j, and "%s" went: %s', (open, words, is) => { expect(isWithAnother(open, went(words))).toBe(is) })
})
