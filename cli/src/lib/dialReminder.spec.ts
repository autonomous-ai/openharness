import { describe, expect, it } from 'vitest'
import { REMIND_CARDS_MAX, REMIND_HEAD_MAX, reminderCards, reminderHead, reminderLine } from './dialReminder.js'

const card = (n: number) => ({ id: n.toString(16).padStart(8, '0'), head: `Card ${n}` })

describe('the reminder of an agent\'s open cards', () => {
  it('reminderLine is the PM\'s line, word for word', () => {
    expect(reminderLine([
      { id: 'a1b2c3d4', head: 'Waiting · Approve the deploy?' },
      { id: '0f0f0f0f', head: 'Run the iOS smoke test' },
    ])).toBe('Dial: you have open cards: a1b2c3d4 Waiting · Approve the deploy?; 0f0f0f0f Run the iOS smoke test.'
      + ' Close each whose need is gone (`harness device notify --done <id>`), and ring any new need.')
  })

  it('a head is 80 code points at most, cut with …, and one line', () => {
    // The emoji sits at the 79th code point, so the cut keeps it whole and adds `…` after it.
    const line = `x\n${'a'.repeat(76)}😀${'b'.repeat(121)}`
    expect([...line].length).toBe(200)
    const head = reminderHead(line)
    const points = [...head]
    expect(points).toHaveLength(REMIND_HEAD_MAX)
    expect(points[78]).toBe('😀')
    expect(points[79]).toBe('…')
    expect(head).not.toMatch(/\p{Cc}/u)
    expect(head).not.toMatch(/\p{Cs}/u)
  })

  // JSON escapes a lone surrogate as \udXXX, 6 bytes a letter: ten such heads would overflow the hook's answer.
  it('a lone surrogate in a head is U+FFFD, 3 bytes in JSON, and the pairs stay', () => {
    const head = reminderHead(`a\uD800b\uDC00😀${'\uDBFF'.repeat(100)}`)
    expect(head).toBe(`a�b�😀${'�'.repeat(74)}…`)
    expect(head).not.toMatch(/\p{Cs}/u)
    expect(Buffer.byteLength(JSON.stringify(reminderHead('\uD800'.repeat(80))))).toBe(2 + 80 * 3)
  })

  it('reminderCards takes 1 to 10 well-formed cards and refuses anything else', () => {
    const ten = Array.from({ length: REMIND_CARDS_MAX }, (_, n) => card(n))
    expect(reminderCards([card(1)])).toEqual([card(1)])
    expect(reminderCards(ten)).toEqual(ten)
    expect(reminderCards([{ id: 'a1b2c3d4', head: reminderHead('h'.repeat(200)) }])).not.toBeNull()

    expect(reminderCards([])).toBeNull()
    expect(reminderCards([...ten, card(10)])).toBeNull()
    expect(reminderCards([{ ...card(1), extra: 1 }])).toBeNull()
    expect(reminderCards([{ id: 'A1B2C3D4', head: 'x' }])).toBeNull()
    expect(reminderCards([{ id: 'a1b2c3d', head: 'x' }])).toBeNull()
    expect(reminderCards([{ id: 'a1b2c3d4' }])).toBeNull()
    expect(reminderCards([{ id: 'a1b2c3d4', head: '' }])).toBeNull()
    expect(reminderCards([{ id: 'a1b2c3d4', head: 'h'.repeat(81) }])).toBeNull()
    expect(reminderCards([{ id: 'a1b2c3d4', head: 'one\ntwo' }])).toBeNull()
    expect(reminderCards([card(1), null])).toBeNull()
    expect(reminderCards({ id: 'a1b2c3d4', head: 'x' })).toBeNull()
    expect(reminderCards('a1b2c3d4 x')).toBeNull()
    expect(reminderCards(null)).toBeNull()
  })
})
