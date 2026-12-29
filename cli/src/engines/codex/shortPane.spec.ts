import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { shortPane } from '../../testing/shortPane.js'
import { CODEX_PARAGRAPH_DRAFT } from '../../lib/__fixtures__/codexParagraphDraft.js'
import * as TAKEOVER from '../../lib/__fixtures__/takeoverScreens.js'
import { composerState } from './composer.js'
import { paneModal, screen } from './screen.js'

/**
 * A dialog taller than its pane loses its top in Claude Code's fullscreen renderer, which keeps no history (#4872); a
 * Codex dialog cut the same way is read the same way. 8 rows cuts every dialog these captures hold (Desktop's floor is
 * 12). Each real Codex capture here is read as a pane 8 rows tall shows it (testing/shortPane.ts): the reading is the
 * one at the capture's full height, or, where the rows cut held what named it, still one that types nothing into a
 * dialog. Captures from lib/__fixtures__ (the permission prompt and the question) and engines/codex/__fixtures__ (the
 * screens before the composer).
 */
const lib = (name: string) => readFileSync(new URL(`../../lib/__fixtures__/${name}`, import.meta.url), 'utf8')
const own = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')

/** Every reading a message, a delivery or a team turn is held by. */
const reading = (capture: string) => {
  const read = screen.inspect(capture)
  return { composer: composerState(capture), modal: paneModal(capture), messageHold: read.messageHold, teamHold: read.teamHold,
    question: read.question?.kind ?? null, idle: read.pane.idle }
}

describe('a Codex dialog in a pane 8 rows tall', () => {
  // Its question, `Would you like to run the following command?`, is cut: the command, its numbered rows and `Press enter to
  // confirm` are still an approval, held as one, and a dialog.
  it('reads the permission prompt permission-codex.txt as at its full height, a menu once its question is cut', () => {
    const capture = lib('permission-codex.txt')
    expect(reading(capture)).toMatchObject({ messageHold: 'permission_open', modal: 'permission' })
    expect(reading(shortPane(capture))).toEqual({ ...reading(capture), modal: 'menu' })
  })

  it.each([['lib', 'question-codex.txt'], ['codex', 'codex-0163-hooks-review.txt'], ['codex', 'codex-0165-open-restricted.txt'],
    ['codex', 'codex-0165-trust-fresh-home.txt'], ['codex', 'codex-0166-open-restricted.txt']])('reads %s/__fixtures__/%s as at its full height', (where, name) => {
    const capture = where === 'lib' ? lib(name) : own(name)
    expect(reading(capture).messageHold).not.toBeNull()
    expect(reading(shortPane(capture))).toEqual(reading(capture))
  })

  // Screens built from Codex's own code (not captures): their titles cut, each still holds every message and delivery,
  // and none reads as an empty prompt.
  it.each(Object.entries(TAKEOVER).filter(([name]) => name.startsWith('CODEX')))('still holds every message at takeoverScreens %s', (_name, capture) => {
    const short = reading(shortPane(capture))
    expect(short.messageHold).not.toBeNull()
    expect(short.teamHold).not.toBeNull()
    expect(short.idle).toBe(false)
  })

  // Codex 0.178.0's update, model and sign-in screens, as captured (#5623): cut the same way, held the same way.
  const captures = ['update-prompt', 'model-migration', 'sign-in'].map((screen) => `${screen}-0.178.0-100x30.txt`)
  it.each(captures)('still holds every message at %s', (name) => {
    const short = reading(shortPane(own(name)))
    expect(short.messageHold).not.toBeNull()
    expect(short.teamHold).not.toBeNull()
    expect(short.idle).toBe(false)
  })
})

describe('a Codex draft in a pane 8 rows tall', () => {
  const rows = CODEX_PARAGRAPH_DRAFT.split('\n')
  const composer = rows.findIndex((row) => row.includes('›'))

  // codexParagraphDraft.ts: a message in paragraphs typed into Codex. A pane 8 rows tall shows its `›` row, the draft's
  // last rows and the footer.
  it('reads a composer grown to fill the pane as a draft to type after', () => {
    const short = [rows[composer], ...rows.slice(-7)].join('\n')
    expect(reading(short)).toEqual(reading(CODEX_PARAGRAPH_DRAFT))
    expect(reading(short)).toMatchObject({ composer: 'ready', messageHold: null, teamHold: 'team_waiting_draft' })
  })

  // With its `›` row cut, nothing on screen says the rows are a draft: held, never typed into.
  it('holds every message once the draft has pushed its `›` row off the pane', () => {
    expect(shortPane(CODEX_PARAGRAPH_DRAFT)).not.toContain('›')
    expect(reading(shortPane(CODEX_PARAGRAPH_DRAFT))).toMatchObject({ composer: 'absent', messageHold: 'prompt_hidden', teamHold: 'team_waiting_idle' })
  })
})
