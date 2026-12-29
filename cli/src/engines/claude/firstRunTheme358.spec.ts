import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CLAUDE_PROMPT } from '../../lib/__fixtures__/rewindPickers.js'
import { stripAnsi } from '../kit/pane.js'
import { screen } from './screen.js'

/**
 * Claude Code 2.1.358's first start in a home with nothing set up (#6257): the text style, then the sign-in. Real captures
 * at 220, 80 and 28 columns (__fixtures__/README.md). Unread, the agent stood there with nobody told.
 */
const own = (name: string) => readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8')
const CAPTURES = ['first-run-theme-2.1.358-220x50', 'first-run-theme-2.1.358-80x24', 'first-run-theme-2.1.358-28x60']
const rows = (name: string) => stripAnsi(own(name)).replace(/\u00a0/g, ' ').split('\n')
const FIRST_RUN = { dialog: 'sign_in', messageHold: 'sign_in_open', teamHold: 'team_waiting_user', question: null, pane: { dialog: true, idle: false } }

describe('Claude Code 2.1.358\'s first start', () => {
  it.each(CAPTURES)('reads %s as the sign-in it opens, held, and no question', (name) => {
    expect(screen.inspect(own(name))).toMatchObject(FIRST_RUN)
  })

  it.each(CAPTURES)('reads %s cut to its rows', (name) => {
    const all = rows(name), first = all.findIndex(row => /❯ ✔ Auto/.test(row))
    expect(first).toBeGreaterThan(0)
    expect(screen.inspect(all.slice(first).join('\n'))).toMatchObject(FIRST_RUN)
  })

  it.each([
    ['another row marked', (row: string) => row.replace(' ❯ ✔ Auto', '   ✔ Auto').replace('     Light mode', ' ❯   Light mode')],
    ['its dark row marked as on Windows', (row: string) => row.replace(' ❯ ✔ Auto', '   Auto').replace(/^ {5}Dark mode$/, ' > ✔ Dark mode')],
    ['its highlighting off', (row: string) => row.replace('disable highlighting', 'enable highlighting')],
  ])('reads it with %s', (_how, change) => {
    const changed = rows('first-run-theme-2.1.358-80x24').map(change)
    expect(changed).not.toEqual(rows('first-run-theme-2.1.358-80x24'))
    expect(screen.inspect(changed.join('\n'))).toMatchObject(FIRST_RUN)
  })

  it.each(CAPTURES)('reads the words of %s in the conversation, or typed in the box, as no dialog', (name) => {
    const words = rows(name).filter(row => row.trim()), rule = '─'.repeat(80)
    expect(screen.inspect(['⏺ The screen says:', ...words, '', CLAUDE_PROMPT].join('\n'))).toMatchObject({ dialog: null, messageHold: null })
    const typed = ['⏺ Done.', '', rule, '❯ it showed me this:', ...words.map(row => `  ${row.replace('❯', '>')}`), rule, '  ? for shortcuts']
    expect(screen.inspect(typed.join('\n')).dialog).toBeNull()
  })

  // `/theme` in a session draws the same rows over another footer: the person's own doing.
  it('reads the same rows over another footer as no sign-in', () => {
    const own358 = rows('first-run-theme-2.1.358-80x24').map(row => row.replace(/enter to continue · ctrl\+t.*/, 'enter to select · esc to cancel'))
    expect(screen.inspect(own358.join('\n')).dialog).toBeNull()
  })
})
