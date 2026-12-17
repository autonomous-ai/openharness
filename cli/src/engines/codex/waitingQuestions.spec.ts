import { readdirSync, readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { isApprovalDialog } from '../kit/questionPane.js'
import { readCapture } from '../waitingScreens/readCapture.js'
import { screen } from './screen.js'

/**
 * Codex 0.178.0's approvals and questions (#5623), read by the parsers Harness already runs: real captures at 100x30,
 * 80x24 and 60x20, and from source where no fake reached the screen (__fixtures__/README.md). An approval is a
 * `permission` the dial answers; an MCP tool approval, an MCP form, request_user_input and a plugin's user
 * verification stay questions the dial answers, never a dialog the person must answer in the terminal (the spec's
 * rule A).
 */
const sizes = (name: string) => ['100x30', '80x24', '60x20'].map(size => `${name}-0.178.0-${size}.txt`)

// No fake reached the network approval: proxy policy refused the host before any prompt (README).
const PERMISSIONS = ['approval-network-0.178.0-from-source.txt', ...sizes('approval-terminal-input'),
  ...sizes('approval-patch'), ...sizes('permissions-request')]
// A plugin's user verification needs its service and a signed device: from source.
const QUESTIONS = [...sizes('mcp-tool-approval'), ...sizes('mcp-elicitation'), ...sizes('request-user-input'),
  'user-verification-0.178.0-from-source.txt']
const FIXTURES = 'engines/codex/__fixtures__/'
const dir = new URL('./__fixtures__/', import.meta.url)
const own = (name: string) => readFileSync(new URL(name, dir), 'utf8')
const prefixes = [...new Set([...PERMISSIONS, ...QUESTIONS].map(file => file.replace(/-0\.178\.0-.*$/, '-0.178.0-')))]
const read = (file: string, kind: 'permission' | 'question') =>
  readCapture('codex', { file: FIXTURES + file, version: '0.178.0' }, kind)

/** A capture's rows and footer (its first row to its last line) above the composer of a ready idle pane, as a reply or
 *  the scrollback would show them once the approval is answered. */
const aboveReadyComposer = (capture: string) => {
  const lines = capture.replace(/\n+$/, '').split('\n')
  const first = lines.findIndex(line => /^\s*[›❯>]?\s*1\.\s/.test(stripVTControlCharacters(line)))
  const idle = own('codex-0.178.0-idle-100x30.txt').split('\n')
  const rule = idle.findIndex(line => /^─{3,}\s*$/.test(stripVTControlCharacters(line)))
  return [...idle.slice(0, rule), ...lines.slice(first), '', ...idle.slice(rule)].join('\n')
}

describe('Codex 0.178.0 approvals and questions', () => {
  it('reads every capture of these screens here', () => {
    expect([...PERMISSIONS, ...QUESTIONS].sort())
      .toEqual(readdirSync(dir).filter(name => prefixes.some(prefix => name.startsWith(prefix))).sort())
  })

  it.each(PERMISSIONS)('reads %s as a permission the dial answers', (file) => {
    const reading = screen.inspect(own(file))
    expect(reading).toMatchObject({ messageHold: 'permission_open', dialog: null, question: { kind: 'question' } })
    const question = reading.question!
    if (question.kind !== 'question') throw new Error('not a question')
    expect(isApprovalDialog(question)).toBe(true)
    expect(question.rows.length).toBeGreaterThanOrEqual(2)
    expect(read(file, 'permission')).toBe('reads')
  })

  it.each(QUESTIONS)('reads %s as a question the dial answers', (file) => {
    const reading = screen.inspect(own(file))
    expect(reading).toMatchObject({ messageHold: 'question_open', dialog: null, question: { kind: 'question' } })
    const question = reading.question!
    if (question.kind !== 'question') throw new Error('not a question')
    expect(isApprovalDialog(question)).toBe(false)
    expect(question.rows.length).toBeGreaterThanOrEqual(2)
    // A pane that cut the question's top would read it `partial`, joined to its hook's question (#4872): no capture
    // here is cut, 60x20 included, so each is whole.
    expect(question.partial).toBeFalsy()
    expect(read(file, 'question')).toBe('reads')
  })

  // A business workspace out of credits asks whether to tell its owner: a yes/no wait, its `Yes (y)` first.
  it('reads the workspace-owner nudge as a permission', () => {
    expect(screen.inspect(own('workspace-owner-nudge-0.178.0-from-source.txt')).messageHold).toBe('permission_open')
  })

  it.each([...PERMISSIONS, ...QUESTIONS])('reads no question from %s\'s rows above a ready composer', (file) => {
    expect(screen.inspect(aboveReadyComposer(own(file))))
      .toMatchObject({ question: null, dialog: null, messageHold: null })
  })
})
