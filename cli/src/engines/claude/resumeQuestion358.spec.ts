import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CLAUDE_PROMPT } from '../../lib/__fixtures__/rewindPickers.js'
import { stripAnsi } from '../kit/pane.js'
import { screen } from './screen.js'

/**
 * Claude Code 2.1.358's question on resuming a long idle conversation (#6257), real captures at 220, 80 and 28 columns
 * (__fixtures__/README.md). It was a question in its last line's words alone, and a Stop there pressed Esc, which resumes:
 * the choice, and what it costs of the usage limit, is the person's, from the pane or from afar.
 */
const own = (name: string) => readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8')
const CAPTURES = ['idle-resume-2.1.358-220x50', 'idle-resume-2.1.358-80x24', 'idle-resume-2.1.358-28x60']
const SUMMARY = { dialog: 'resume', messageHold: 'resume_open', teamHold: 'team_waiting_user', question: null, pane: { dialog: true, idle: false } }
const COST = 'This conversation has been inactive for 1d 6h 5m and is 250.2k tokens long. Resuming it will use about 13% of your 5-hour usage limit.'
const asked = (question: string) => ({ dialog: null, messageHold: 'resume_open', teamHold: 'team_waiting_user',
  pane: { idle: false, draft: false }, question: { kind: 'question', question, multi: false, typeRow: null, rows: [{ number: '1', label: 'Resume' }, { number: '2', label: 'Start a new conversation' }] } })
const TITLE = 'Resume this conversation?', WHOLE = `${TITLE} ${COST}`
const RESUME = asked(WHOLE)
const rows = (name: string) => stripAnsi(own(name)).replace(/\u00a0/g, ' ').split('\n')
/** The dialog's own rows, from its title on. */
const dialog = (name: string) => {
  const all = rows(name)
  return all.slice(all.findLastIndex(row => /^─+$/.test(row.trim())) + 1).filter(row => row.trim())
}

describe('Claude Code 2.1.358\'s question on resuming a long idle conversation', () => {
  it.each(CAPTURES)('reads %s whole, as a question with its own hold', (name) => {
    expect(screen.inspect(own(name))).toMatchObject(RESUME)
  })

  // A pane too short scrolls the dialog: its title, its second row or both rows are off it, and its footer stays. After a
  // Ctrl-C the footer is another for under a second, in which a second Ctrl-C resumes. With its scrollback the question is
  // whole, but where the title itself is broken in a word; from the pane's own rows alone, where they have the title.
  it.each([
    ['idle-resume-2.1.358-80x11', WHOLE, WHOLE], ['idle-resume-2.1.358-80x9', WHOLE, WHOLE], ['idle-resume-2.1.358-80x5', WHOLE, TITLE],
    ['idle-resume-second-2.1.358-80x9', WHOLE, TITLE], ['idle-resume-2.1.358-40x13', WHOLE, TITLE], ['idle-resume-2.1.358-24x40', WHOLE, WHOLE],
    ['idle-resume-2.1.358-16x50', TITLE, TITLE], ['idle-resume-ctrl-c-2.1.358-80x24', WHOLE, WHOLE], ['idle-resume-ctrl-c-2.1.358-28x40', WHOLE, WHOLE],
  ])('reads %s with both its answers', (name, question, inSight) => {
    expect(screen.inspect(own(name))).toMatchObject(asked(question))
    const height = Number(/x(\d+)$/.exec(name)![1])
    expect(screen.inspect(own(name).replace(/\n$/, '').split('\n').slice(-height).join('\n'))).toMatchObject(asked(inSight))
  })

  it.each([
    ['its second row marked', (row: string) => row.replace('❯ 1.', '  1.').replace('  2. Start', '❯ 2. Start')],
    ['marked as on Windows', (row: string) => row.replace('❯', '>')],
    ['no word on looking it up', (row: string) => row.replace(/ {2}Claude can look.*/, '').replace(/^ +it later$/, '')],
  ])('reads it with %s', (_how, change) => {
    const changed = rows('idle-resume-2.1.358-80x24').map(change)
    expect(changed).not.toEqual(rows('idle-resume-2.1.358-80x24'))
    expect(screen.inspect(changed.join('\n'))).toMatchObject(RESUME)
  })

  // From the binary's strings (2.1.351 and 2.1.358): the same choice where a summary was saved.
  it('reads the choice of a saved summary as the resume dialog, no question', () => {
    const shown = ['─'.repeat(80), '  Resuming the full session uses a lot of your usage limits. Resuming from a summary uses less.', '',
      '  ❯ 1. Resume from summary (instant, recommended)', '    2. Resume full session as-is', "    3. Don't ask again", '', '  enter to confirm · esc to cancel']
    expect(screen.inspect(shown.join('\n'))).toMatchObject(SUMMARY)
  })

  it.each(CAPTURES)('reads the words of %s in the conversation as no dialog', (name) => {
    const said = ['⏺ The screen says:', ...dialog(name)].join('\n')
    expect(screen.inspect(`${said}\n\n${CLAUDE_PROMPT}`)).toMatchObject({ dialog: null, messageHold: null })
  })

  it.each(CAPTURES)('reads the words of %s typed in the box as no dialog', (name) => {
    const rule = '─'.repeat(80)
    const typed = ['⏺ Done.', '', rule, '❯ it asked me this:', ...dialog(name).map(row => row.replace('❯', '>')), rule, '  ? for shortcuts'].join('\n')
    expect(screen.inspect(typed).dialog).toBeNull()
    expect(screen.inspect(typed).messageHold).not.toBe('resume_open')
  })

  it('reads the agent\'s own question in the same words as the question', () => {
    const asked = own('ask-one-2.1.357-80x24').split('\n'), plain = asked.map(line => stripAnsi(line))
    const first = plain.findIndex(line => /❯ 1\. /.test(line)), ask = plain.findLastIndex((line, index) => index < first && line.trim() !== '')
    const second = plain.findIndex(line => /^\s*2\. /.test(line))
    expect(second).toBeGreaterThan(first)
    const changed = asked.with(ask, ' Resume this conversation?').with(first, ' ❯ 1. Resume').with(first + 1, '      enter to confirm · esc to resume')
      .with(second, '   2. Start a new conversation')
    expect(screen.inspect(changed.join('\n'))).toMatchObject({ dialog: null, messageHold: 'question_open', question: { kind: 'question' } })
  })
})
