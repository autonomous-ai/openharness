import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CLAUDE_PROMPT } from '../../lib/__fixtures__/rewindPickers.js'
import { stripAnsi } from '../kit/pane.js'
import { screen } from './screen.js'

/**
 * Claude Code 2.1.358's start screens (#6250), real captures at 220, 80 and 28 columns (__fixtures__/README.md). It asks
 * for a folder's trust in new words, `Trust this folder?`, and in more of them: over a repository, a worktree, the home
 * folder, a folder whose settings an earlier Yes doesn't cover, and a folder added to a session. Unread, each stood with
 * nobody told, and a message sent there got no answer. At 28 columns every one of the start screens wraps its rows.
 */
const own = (name: string) => readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8')
const WIDTHS = ['220x50', '80x24', '28x60']
const at = (name: string) => WIDTHS.map(size => `${name}-2.1.358-${size}`)

const TRUST = [...at('trust'), 'trust-home-2.1.358-80x24', ...at('trust-repository'), ...at('trust-worktree'), ...at('trust-home-repository'),
  'trust-permissions-2.1.358-80x24', 'trust-worktree-permissions-2.1.358-80x24']
const ADDED = [...at('add-dir'), 'add-dir-typed-2.1.358-80x24']
const READ = [
  ...[...TRUST, ...ADDED, ...at('mcp-approve-one'), ...at('mcp-approve-several'), ...at('claudemd-external-imports')].map(name => [name, 'trust', 'trust_open'] as const),
  ...at('sign-in').map(name => [name, 'sign_in', 'sign_in_open'] as const),
  ...at('bypass-warning').map(name => [name, 'bypass', 'bypass_open'] as const),
  ...at('apikey-approve').map(name => [name, 'api_key', 'api_key_open'] as const),
]
const rows = (name: string) => stripAnsi(own(name)).replace(/\u00a0/g, ' ').split('\n')
const words = (name: string) => rows(name).filter(row => row.trim() && !/^[─▔]+$/.test(row.trim())).map(row => `  ${row.trim()}`)

describe('Claude Code 2.1.358\'s start screens', () => {
  it('reads every capture of them here', () => {
    const START = /^((?:trust|add-dir|mcp-approve|claudemd-external-imports|sign-in|bypass-warning|apikey-approve)-.*2\.1\.358-.*)\.txt$/
    expect(READ.map(([name]) => name).sort())
      .toEqual(readdirSync(new URL('./__fixtures__/', import.meta.url)).flatMap(name => START.exec(name)?.[1] ?? []).sort())
  })

  it.each(READ)('reads %s as the %s dialog, held, and no question', (name, dialog, hold) => {
    expect(screen.inspect(own(name))).toMatchObject({
      dialog, messageHold: hold, teamHold: 'team_waiting_user', question: null, pane: { dialog: true, idle: false },
    })
  })

  // A pane too short cuts the top off: the title and the body go, and the rows stay.
  it.each([...TRUST, ...ADDED])('reads %s cut to its rows as the trust dialog', (name) => {
    const lines = own(name).split('\n'), no = rows(name).findIndex(row => /^\s*❯ No, /.test(row))
    expect(no).toBeGreaterThan(0)
    expect(screen.inspect(lines.slice(no).join('\n'))).toMatchObject({ dialog: 'trust', messageHold: 'trust_open' })
  })

  // Claude Code draws `>` for its marker in the Harness terminal on Windows, and says so in the footer's place at a Ctrl-C.
  it.each([
    ['marked as on Windows', (row: string) => row.replace('❯', '>')],
    ['after one Ctrl-C', (row: string) => row.replace(/enter to confirm.*/, 'Press Ctrl-C again to exit')],
  ])('reads the trust question %s as the dialog', (_how, change) => {
    const changed = rows('trust-2.1.358-80x24').map(change)
    expect(changed).not.toEqual(rows('trust-2.1.358-80x24'))
    expect(screen.inspect(changed.join('\n'))).toMatchObject({ dialog: 'trust', messageHold: 'trust_open' })
  })

  it('reads its rows wrapped at 20 columns', () => {
    const narrow = ['─'.repeat(20), ' ❯ No, continue', '   without its', '   permissions', '   Yes, I trust', '   this folder', '', ' enter to confirm ·', ' esc to cancel']
    expect(screen.inspect(narrow.join('\n'))).toMatchObject({ dialog: 'trust', messageHold: 'trust_open' })
  })

  it('reads the agent\'s question whose last row quotes the dialog to its footer as the question', () => {
    const asked = own('ask-one-2.1.357-80x24').split('\n'), first = asked.findIndex(line => /❯ 1\. /.test(stripAnsi(line)))
    const quote = ['      No, exit', '      Yes, I trust this folder', '      enter to confirm · esc to cancel']
    const cut = [...asked.slice(0, first + 1), ...quote, '   2. Type something.', '', ' Enter to select · ↑/↓ to navigate · Esc to cancel']
    expect(screen.inspect(cut.join('\n')).dialog).toBeNull()
  })

  // From the binary's strings: forms no capture reached.
  it.each([
    ['No, exit', 'Yes, trust every listed worktree'], ['No, exit', 'Yes, I trust this folder and its repository'],
    ['No, continue without this folder\'s plugins and agent hooks', 'Yes, I trust this folder'],
    ['No, continue without trusting the repository', 'Yes, I trust this repository'],
  ])('reads %s over %s as the trust dialog', (no, yes) => {
    const changed = rows('trust-2.1.358-80x24').map(row => row.replace('No, exit', no).replace('Yes, I trust this folder', yes))
    expect(screen.inspect(changed.join('\n'))).toMatchObject({ dialog: 'trust', messageHold: 'trust_open' })
  })

  it.each([...TRUST, ...ADDED])('reads %s with Yes marked as the same dialog', (name) => {
    const marked = own(name).split('\n').map(line => /^\s*❯/.test(stripAnsi(line)) ? stripAnsi(line).replace('❯', ' ')
      : /^\s*Yes, /.test(stripAnsi(line)) ? stripAnsi(line).replace('  Yes', '❯ Yes') : line)
    expect(marked.filter(line => /❯ Yes, /.test(line))).toHaveLength(1)
    expect(screen.inspect(marked.join('\n'))).toMatchObject({ dialog: 'trust', messageHold: 'trust_open', question: null })
  })

  // The whole screen's words in a reply over the prompt box, or typed in the box: no dialog, and nothing held for one.
  it.each([...TRUST, ...ADDED])('reads the words of %s in the conversation as no dialog', (name) => {
    const said = ['⏺ The screen says:', ...words(name)].join('\n')
    expect(screen.inspect(`${said}\n\n${CLAUDE_PROMPT}`)).toMatchObject({ dialog: null, messageHold: null })
  })

  it.each([...TRUST, ...ADDED])('reads the words of %s typed in the box as no dialog', (name) => {
    const rule = '─'.repeat(80)
    const typed = ['⏺ Done.', '', rule, '❯ it asked me this:', ...words(name).map(row => row.replace('❯', '>')), rule, '  ? for shortcuts'].join('\n')
    expect(screen.inspect(typed).dialog).toBeNull()
    expect(screen.inspect(typed).messageHold).not.toBe('trust_open')
  })

  // Under a dialog of another kind, which a `▔` rule stands over, the conversation is on the screen with no box.
  it('reads the words over another dialog as that dialog', () => {
    const menu = ['⏺ The screen says:', ...words('trust-2.1.358-80x24'), '', '▔'.repeat(80), '  Select model', '', '  ❯ 1. Default', '    2. Opus', '', '  enter to confirm · esc to cancel']
    expect(screen.inspect(menu.join('\n')).dialog).toBeNull()
  })

  // The agent's own question may ask the same, in its rows or in what it says under one: it stays a question.
  it.each([
    ['in its rows', 'Trust this folder?', 'Yes, I trust this folder', 'No, exit'],
    ['under a row', 'Trust this folder?', 'Yes', 'Yes, I trust this folder'],
    ['of an added folder', 'Adding a new directory: src/api. OK?', 'Yes', 'Yes, add it'],
  ])('reads the agent\'s own question in the same words, %s, as the question', (_where, title, label, description) => {
    const asked = own('ask-one-2.1.357-80x24').split('\n'), plain = asked.map(line => stripAnsi(line))
    const first = plain.findIndex(line => /❯ 1\. /.test(line)), ask = plain.findLastIndex((line, index) => index < first && line.trim() !== '')
    expect(ask).toBeGreaterThan(0)
    const changed = asked.with(ask, ` ${title}`).with(first, ` ❯ 1. ${label}`).with(first + 1, `      ${description}`)
    expect(screen.inspect(changed.join('\n'))).toMatchObject({ dialog: null, question: { kind: 'question' } })
  })

  it('reads a fetch permission whose prompt says the words as the permission', () => {
    const asked = own('permission-fetch-long-2.1.357-80x24').split('\n'), first = asked.findIndex(line => /❯ 1\. /.test(stripAnsi(line)))
    const changed = asked.toSpliced(first - 3, 0, ' Trust this folder?', '   No, exit', '   Yes, I trust this folder')
    expect(screen.inspect(changed.join('\n'))).toMatchObject({ dialog: null, question: { kind: 'question', command: expect.stringContaining('example.invalid') } })
  })
})
