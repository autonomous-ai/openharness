import { describe, expect, it } from 'vitest'
import { stripAnsi } from './pane.js'

const ESC = '\u001b'

describe('stripAnsi', () => {
  it.each([['ST', `${ESC}\\`], ['BEL', '\u0007']])('takes a link\'s codes out as it does colours, its letters kept (%s)', (_what, end) => {
    expect(stripAnsi(`${ESC}[1mread ${ESC}]8;id=a;https://example.invalid/a${end}the docs${ESC}]8;;${end}${ESC}[0m now`)).toBe('read the docs now')
  })

  it('a link\'s code cut short takes no letter after it', () => {
    const cut = `one ${ESC}]8;;https://example.invalid/a\ntwo\n${ESC}]8;;https://example.invalid/b${ESC}\\three${ESC}]8;;${ESC}\\`
    expect(stripAnsi(cut)).toBe(`one ${ESC}]8;;https://example.invalid/a\ntwo\nthree`)
    expect(stripAnsi(`one ${ESC}]8;;https://example.invalid/a${ESC}[1m two`)).toBe(`one ${ESC}]8;;https://example.invalid/a two`)
  })
})
