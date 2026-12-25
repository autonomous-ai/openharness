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

  // A pane too short cuts the top off: the title goes, and the question's rows stay.
  it.each(TRUST)('reads %s with its title cut off as the trust dialog', (name) => {
    const lines = own(name).split('\n'), title = rows(name).findIndex(row => /^\s*Trust this /.test(row))
    expect(title).toBeGreaterThan(0)
    expect(screen.inspect(lines.slice(title + 1).join('\n'))).toMatchObject({ dialog: 'trust', messageHold: 'trust_open' })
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

  // The agent's own question may ask the same: its rows are numbered, and stay offered.
  it('reads the agent\'s own question in the trust question\'s words as the question', () => {
    const asked = own('question-2opt-2.1.339-60x13').split('\n')
    const first = asked.findIndex(line => /❯ 1\. /.test(stripAnsi(line)))
    expect(first).toBeGreaterThan(0)
    const title = asked.findLastIndex((line, index) => index < first && stripAnsi(line).trim() !== '')
    const changed = asked.map((line, index) => index === title ? ' Trust this folder?' : index === first ? ' ❯ 1. Yes, I trust this folder' : line)
    expect(screen.inspect(changed.join('\n'))).toMatchObject({ dialog: null, question: { kind: 'question' } })
  })
})
