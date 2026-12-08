import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeCappedRule } from '../kit/pane.js'
import { composerState } from './composer.js'
import { screen } from './screen.js'

/**
 * Issue #4815: a long `harness send` into an idle Claude Code agent was typed, then its Enter held as `prompt_hidden`.
 * Claude Code 2.1.339 caps a tall draft: the prompt box's top rule reads `─── ↑ 12 more ───…` and its `❯` row scrolls
 * out of the box, which shows only the draft's last rows. These are real panes of Claude Code 2.1.339 with a draft of
 * about 1500 characters typed and no Enter, read with `tmux capture-pane -e -p` at 100x27 (the issue's short pane) and
 * 60x40.
 */
const fixture = (size: string) => readFileSync(new URL(`./__fixtures__/capped-draft-2.1.339-${size}.txt`, import.meta.url), 'utf8')
const capped = [fixture('100x27'), fixture('60x40')]

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const on = (name: NodeJS.Platform) => Object.defineProperty(process, 'platform', { ...platform, value: name })
afterEach(() => { Object.defineProperty(process, 'platform', platform) })

const CAPPED_RULE = /^─{3,} ↑ \d+ more ─+$/
const RULE = '─'.repeat(40)

/** [capture] with its last draft row, the one above the box's bottom rule, replaced by [row]. */
const lastDraftRow = (capture: string, row: string) => {
  const lines = capture.split('\n')
  const bottom = lines.findLastIndex(line => /^─{3,}$/.test(stripVTControlCharacters(line)))
  lines[bottom - 1] = row
  return lines.join('\n')
}

/** [capture] with [rows] of a conversation in the blank rows under Claude Code's header, over the box. */
const withConversation = (capture: string, rows: string[]) => {
  const lines = capture.split('\n')
  lines.splice(5, rows.length, ...rows)
  return lines.join('\n')
}

/** [capture] with its footer row (`  ⏵⏵ auto mode on …`) replaced by [rows]. */
const withFooter = (capture: string, rows: string) => {
  const lines = capture.split('\n')
  lines[lines.findIndex(line => /^ {2}⏵⏵ auto mode on/.test(stripVTControlCharacters(line)))] = rows
  return lines.join('\n')
}

describe('a Claude Code 2.1.339 prompt box capped over a tall draft', () => {
  it('the captures show the capped rule this reads, and no `❯` row', () => {
    for (const capture of capped) {
      const lines = stripVTControlCharacters(capture).split('\n')
      expect(lines.some(line => CAPPED_RULE.test(line))).toBe(true)
      expect(lines.some(line => /^[❯>]/.test(line))).toBe(false)
    }
  })

  it('takes the Enter: the box is found, nothing holds the delivery', () => {
    for (const capture of capped) {
      expect(composerState(capture)).toBe('ready')
      expect(screen.inspect(capture)).toMatchObject({ messageHold: null, question: null })
    }
  })

  it('on Windows, takes the Enter under the capped rule too', () => {
    on('win32')
    for (const capture of capped) {
      expect(composerState(capture)).toBe('ready')
      expect(screen.inspect(capture).messageHold).toBeNull()
    }
  })

  // Claude Code draws `>` for its marker in the Harness terminal on Windows (kit/pane.ts `claudeWindowsComposer`).
  it('on Windows, still finds an uncapped `>` box', () => {
    on('win32')
    for (const capture of capped) {
      const lines = capture.split('\n')
      const top = lines.findIndex(line => CAPPED_RULE.test(stripVTControlCharacters(line)))
      lines[top] = '─'.repeat(60)
      // Claude Code draws a no-break space after its marker.
      lines[top + 1] = `>\u00a0${stripVTControlCharacters(lines[top + 1]).trim()}`
      const windows = lines.join('\n')
      expect(composerState(windows)).toBe('ready')
      expect(screen.inspect(windows).messageHold).toBeNull()
    }
  })

  // With no `❯` row in the box, the dialog readers read from the person's last message down, the reply under it included:
  // a reply asking "Do you want to …?", or quoting the trust question, held the Enter as a dialog's.
  it('never reads the conversation over the capped box as a dialog in front of it', () => {
    const reply = ['❯ fix the retry in the uploader', '', '⏺ Done: the retry backs off now. Do you want to keep', '  the old backoff too?']
    const quoted = ['⏺ The first screen asked:', '  Quick safety check: Is this a project you created or one you trust?',
      '  ❯ No, exit', '  Yes, I trust this folder']
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      for (const capture of capped) {
        for (const rows of [reply, quoted]) expect(screen.inspect(withConversation(capture, rows))).toMatchObject({ messageHold: null, question: null })
      }
    }
  })

  it('reads a slash suggestion under the capped box as a popup', () => {
    for (const capture of capped) {
      const popup = withFooter(lastDraftRow(capture, '  and then /mo'), '  /model   Set the AI model for Claude Code')
      expect(composerState(popup)).toBe('popup')
    }
  })

  it('reads a dialog under the capped rule as no prompt', () => {
    for (const capture of capped) {
      expect(composerState(lastDraftRow(capture, ' Do you want to proceed?'))).toBe('absent')
      expect(composerState(lastDraftRow(capture, 'Do you want to proceed?'))).toBe('absent')
      const ruled = withFooter(capture, `${RULE}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No`)
      expect(composerState(ruled)).toBe('absent')
      // Read from the capped top rule down, the dialog under the box still holds the Enter.
      expect(screen.inspect(ruled).messageHold).not.toBeNull()
    }
  })
})

/**
 * A row the person typed is never the box's top rule: only Claude Code's own, drawn at the edge, is. Their words
 * `↑ 3 more` are a draft row; their indented rule of `─` is read as every box here reads one, as the box's bottom, so the
 * real bottom rule under it holds the message, as before.
 */
describe('a draft row the person typed with `↑ 3 more` in it', () => {
  const words = '  see the ↑ 3 more lines above'
  const rule = '  ─── ↑ 3 more ───'
  const footer = '  ⏵⏵ auto mode on (shift+tab to cycle)'
  const box = (row: string) => ['⏺ answer', '', RULE, '❯ first line', row, RULE, footer].join('\n')
  const tall = (above: string, row: string) => [above, row, '  the last line', RULE, '', footer].join('\n')

  it('reads a `❯` box as before', () => {
    expect(composerState(box(words))).toBe('ready')
    expect(composerState(box(rule))).toBe('absent')
  })

  it('reads a capped box by its own top rule', () => {
    for (const capture of capped) {
      expect(composerState(lastDraftRow(capture, words))).toBe('ready')
      expect(composerState(lastDraftRow(capture, rule))).toBe('absent')
    }
  })

  it('reads a draft taller than the pane as before', () => {
    expect(composerState(tall('  more of the draft', words))).toBe('ready')
    expect(composerState(tall('  more of the draft', rule))).toBe('absent')
    // The conversation at the edge above the row: no box.
    expect(composerState(tall('⏺ answer', words))).toBe('absent')
    expect(composerState(tall('⏺ answer', rule))).toBe('absent')
  })
})

/**
 * Issue #4834: after `/rename`, Claude Code 2.1.339 draws the session's name at the end of the box's top rule, the capped
 * one too: `─── ↑ 8 more ────…──── harness-po ─`. These are real panes of Claude Code 2.1.339 after `/rename harness-po`,
 * with a draft of about 1500 characters typed and no Enter, read as above at 100x27 and 60x40.
 */
describe('a capped Claude Code 2.1.339 prompt box after `/rename`', () => {
  const renamedFixture = (size: string) =>
    readFileSync(new URL(`./__fixtures__/capped-draft-renamed-2.1.339-${size}.txt`, import.meta.url), 'utf8')
  const renamed = [renamedFixture('100x27'), renamedFixture('60x40')]
  const NAMED_RULE = /^─{3,} ↑ \d+ more ─+ harness-po ─$/

  it('the captures show the capped rule ending in the name, and no `❯` row under it', () => {
    for (const capture of renamed) {
      const lines = stripVTControlCharacters(capture).split('\n')
      const top = lines.findIndex(line => NAMED_RULE.test(line))
      expect(top).toBeGreaterThan(0)
      expect(lines.slice(top).some(line => /^[❯>]/.test(line))).toBe(false)
    }
  })

  it('takes the Enter: the box is found, nothing holds the delivery', () => {
    for (const name of ['darwin', 'win32'] as const) {
      on(name)
      for (const capture of renamed) {
        expect(composerState(capture)).toBe('ready')
        expect(screen.inspect(capture)).toMatchObject({ messageHold: null, question: null })
      }
    }
  })

  it('never reads a draft row the person typed as the top rule', () => {
    for (const capture of renamed) {
      const typed = lastDraftRow(capture, '  ─── ↑ 3 more ─── harness-po ─')
      const lines = typed.split('\n')
      expect(claudeCappedRule(lines)).toBe(lines.findIndex(line => NAMED_RULE.test(stripVTControlCharacters(line))))
      expect(composerState(typed)).toBe('absent')
    }
  })

  it('a dialog under the renamed capped rule still holds the Enter', () => {
    for (const capture of renamed) {
      // Its rows right under the rule, indented one column or at the edge, are not a draft's.
      for (const row of [' Do you want to proceed?', 'Do you want to proceed?']) {
        expect(composerState(lastDraftRow(capture, row))).toBe('absent')
        expect(screen.inspect(lastDraftRow(capture, row)).messageHold).not.toBeNull()
      }
      const ruled = withFooter(capture, `${RULE}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No`)
      expect(composerState(ruled)).toBe('absent')
      expect(screen.inspect(ruled).messageHold).not.toBeNull()
    }
  })
})
