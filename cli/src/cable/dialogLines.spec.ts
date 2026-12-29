import { describe, expect, it } from 'vitest'

import type { PersonDialog } from '../engines/facets/screen.js'
import { DIALOG_LINES } from '../lib/dialogLines.js'
import { dialogLine, dialTakes, isPersonDialog } from './dialogLines.js'

describe('the dialog lines (#5479)', () => {
  it('names each kind from the one table', () => {
    for (const kind of Object.keys(DIALOG_LINES) as PersonDialog[]) expect(dialogLine(kind), kind).toBe(DIALOG_LINES[kind])
    expect(dialogLine('account')).toBe('Choose a Claude account')
  })

  it('knows only its own kinds', () => {
    expect(isPersonDialog('trust')).toBe(true)
    for (const value of ['rewind', 'toString', '', 1]) expect(isPersonDialog(value), String(value)).toBe(false)
  })

  it('gives the dial every kind but Codex\'s update prompt (#6016)', () => {
    expect((Object.keys(DIALOG_LINES) as PersonDialog[]).filter((kind) => !dialTakes(kind))).toEqual(['update'])
  })
})
