import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { shortPane } from '../../testing/shortPane.js'
import { CLAUDE_REWIND_CONFIRM, CLAUDE_REWIND_LIST } from '../../lib/__fixtures__/rewindPickers.js'
import * as TAKEOVER from '../../lib/__fixtures__/takeoverScreens.js'
import { claudeCappedRule } from '../kit/pane.js'
import { composerState } from './composer.js'
import { paneModal, screen } from './screen.js'

/**
 * A dialog taller than its pane loses its top in Claude Code's fullscreen renderer, which keeps no history (#4872); 8 rows
 * cuts every dialog these captures hold (Desktop's floor is 12). The daemon reads Claude Code's screen from what tmux shows
 * of the pane, so each real capture here is read as a pane 8 rows tall shows it (testing/shortPane.ts): the reading is the
 * one at the capture's full height, or, where the rows cut held what named it, still one that types nothing into a
 * dialog. Captures from lib/__fixtures__ (permission prompts and questions) and engines/claude/__fixtures__ (drafts).
 */
const lib = (name: string) => readFileSync(new URL(`../../lib/__fixtures__/${name}`, import.meta.url), 'utf8')
const own = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')

/** Every reading a message, a delivery or a team turn is held by. */
const reading = (capture: string) => {
  const read = screen.inspect(capture)
  return { composer: composerState(capture), modal: paneModal(capture), messageHold: read.messageHold, teamHold: read.teamHold,
    question: read.question?.kind ?? null, idle: read.pane.idle }
}

describe('a Claude Code dialog in a pane 8 rows tall', () => {
  it.each(['permission-claude.txt', 'permission-claude-edit.txt', 'permission-claude-plan.txt'])(
    'reads the permission prompt %s as at its full height', (name) => {
      const capture = lib(name)
      expect(reading(capture)).toMatchObject({ messageHold: 'permission_open', modal: 'permission' })
      expect(reading(shortPane(capture))).toEqual(reading(capture))
    })

  // The question's title and its highlighted `❯ 1.` row are cut: what is left is its other options, its inner rule and its
  // key hints. Read as anything but a question, a person's message is typed into it and its Enter picks an answer.
  it.each(['question-single.txt', 'question-multi.txt', 'question-tabs.txt'])(
    'reads the question %s as at its full height', (name) => {
      const capture = lib(name)
      expect(reading(capture)).toMatchObject({ messageHold: 'question_open', teamHold: 'team_waiting_user' })
      expect(reading(shortPane(capture))).toEqual(reading(capture))
    })

  // Screens built from Claude Code's own code (not captures): their titles cut, each still holds every message and
  // delivery, and none reads as an empty prompt.
  it.each([['rewindPickers CLAUDE_REWIND_LIST', CLAUDE_REWIND_LIST], ['rewindPickers CLAUDE_REWIND_CONFIRM', CLAUDE_REWIND_CONFIRM],
    ...Object.entries(TAKEOVER).filter(([name]) => name.startsWith('CLAUDE')).map(([name, capture]) => [`takeoverScreens ${name}`, capture])])(
    'still holds every message at %s', (_name, capture) => {
      const short = reading(shortPane(capture))
      expect(short.messageHold).not.toBeNull()
      expect(short.teamHold).not.toBeNull()
      expect(short.idle).toBe(false)
    })
})

describe('a Claude Code draft in a pane 8 rows tall', () => {
  it.each(['capped-draft-2.1.339-100x27.txt', 'capped-draft-2.1.339-60x40.txt', 'multiline-draft-dialog-words-2.1.339-100x30.txt',
    'renamed-session-2.1.317-120.txt', 'renamed-session-2.1.317-60.txt'])('reads %s as at its full height', (name) => {
    const capture = own(name)
    expect(reading(shortPane(capture))).toEqual(reading(capture))
  })

  // At full height the person's `❯ /rename harness-po` over the box reads as the prompt row, its words as a draft; 8 rows
  // show only the box's last rows. Either way the delivery waits and the person's own message is typed into the box.
  it.each(['capped-draft-renamed-2.1.339-100x27.txt', 'capped-draft-renamed-2.1.339-60x40.txt'])('reads %s as a box to type into', (name) => {
    const capture = own(name)
    const { teamHold, ...rest } = reading(capture)
    expect(teamHold).toBe('team_waiting_draft')
    expect(reading(shortPane(capture))).toEqual({ ...rest, teamHold: 'team_waiting_idle' })
  })

  // Claude Code caps the box to the rows it has (2.1.339, #4815): a pane 8 rows tall shows the capped top rule, the
  // draft's last rows, the bottom rule and the footer.
  it.each(['capped-draft-2.1.339-100x27.txt', 'capped-draft-2.1.339-60x40.txt', 'capped-draft-renamed-2.1.339-100x27.txt',
    'capped-draft-renamed-2.1.339-60x40.txt'])('reads the box of %s capped to 8 rows as a draft to type after', (name) => {
    const lines = own(name).split('\n')
    while (!stripVTControlCharacters(lines.at(-1)!).trim()) lines.pop()
    const top = claudeCappedRule(lines)
    lines.splice(top + 1, lines.length - top - 8)
    const short = lines.slice(top).join('\n')
    expect(short.split('\n')).toHaveLength(8)
    expect(reading(short)).toEqual({ composer: 'ready', modal: null, messageHold: null, teamHold: 'team_waiting_idle', question: null, idle: false })
  })

  // A draft taller than the pane, its top rule and `❯` row gone: only the footer under the bottom rule says it is the box
  // (kit/pane.ts claudeTallDraftBottom). At 60 columns Claude Code 2.1.337 wraps a long mode's footer, the effort it runs
  // at on a row of its own; read as no footer, a message typed into the box was never sent.
  it('reads a draft taller than the pane over a wrapped footer as a box to type after', () => {
    const capture = own('tall-draft-bypass-2.1.337-60x12.txt')
    for (const pane of [capture, shortPane(capture)]) {
      expect(reading(pane)).toEqual({ composer: 'ready', modal: null, messageHold: null, teamHold: 'team_waiting_idle', question: null, idle: false })
    }
  })
})
