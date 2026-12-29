import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen as claudeScreen } from '../claude/screen.js'
import { screen as codexScreen } from '../codex/screen.js'
import { readCapture } from './readCapture.js'

const QUOTA = 'cable/__fixtures__/quotaStops.ts'
const TAKEOVER = 'lib/__fixtures__/takeoverScreens.ts'
// The check never reads a capture's version: verifyProblems compares it with the screen's `since`.
const at = (file: string) => ({ file, version: '0.0.0' })
const row = (key: string) => ({ file: QUOTA, export: 'QUOTA_CASES', key, version: '0.0.0' })

const SRC = new URL('../../', import.meta.url)
const text = (file: string) => readFileSync(new URL(file, SRC), 'utf8')

describe('readCapture', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('reads lib/__fixtures__/permission-claude.txt as a Claude Code permission and not a question', () => {
    const capture = at('lib/__fixtures__/permission-claude.txt')
    expect(readCapture('claude', capture, 'permission')).toBe('reads')
    expect(readCapture('claude', capture, 'question')).toBe('misread')
  })

  it('reads engines/claude/__fixtures__/usage-limit-menu-2.1.346-100x30.txt as a question and not a permission', () => {
    const capture = at('engines/claude/__fixtures__/usage-limit-menu-2.1.346-100x30.txt')
    expect(readCapture('claude', capture, 'question')).toBe('reads')
    expect(readCapture('claude', capture, 'permission')).toBe('misread')
  })

  it('reads engines/claude/__fixtures__/trust-2.1.347-100x30.txt as trust and not sign_in', () => {
    const capture = at('engines/claude/__fixtures__/trust-2.1.347-100x30.txt')
    expect(readCapture('claude', capture, 'trust')).toBe('reads')
    expect(readCapture('claude', capture, 'sign_in')).toBe('misread')
  })

  it('reads takeoverScreens.ts CLAUDE_ACCOUNT_PROMPT as account', () => {
    const capture = { file: TAKEOVER, export: 'CLAUDE_ACCOUNT_PROMPT', version: '0.0.0' }
    expect(readCapture('claude', capture, 'account')).toBe('reads')
    expect(readCapture('claude', capture, 'question')).toBe('misread')
  })

  it('reads engines/codex/__fixtures__/async-question-queued-0.174.0-100x30.txt as queued, and codex-0.172.0-approval-100x30.txt as a permission and not queued', () => {
    expect(readCapture('codex', at('engines/codex/__fixtures__/async-question-queued-0.174.0-100x30.txt'), 'queued')).toBe('reads')
    const approval = at('engines/codex/__fixtures__/codex-0.172.0-approval-100x30.txt')
    expect(readCapture('codex', approval, 'permission')).toBe('reads')
    expect(readCapture('codex', approval, 'queued')).toBe('misread')
  })

  it('reads the QUOTA_CASES rows "Codex no time" and "Codex selected model at capacity" as quota, and "Not a stop" as no quota', () => {
    expect(readCapture('codex', row('Codex no time'), 'quota')).toBe('reads')
    expect(readCapture('codex', row('Codex selected model at capacity'), 'quota')).toBe('reads')
    expect(readCapture('claude', row('Not a stop'), 'quota')).toBe('misread')
  })

  it('reads only what the question watcher rings for: a cut dialog is no question, answers sent no queued question', () => {
    // Cut at the top, its question gone: the watcher announces it only joined to its hook's question, which no capture holds.
    expect(readCapture('claude', at('engines/claude/__fixtures__/question-2opt-2.1.339-60x12.txt'), 'question')).toBe('misread')
    expect(readCapture('claude', at('engines/claude/__fixtures__/question-huge-2.1.339-60x12.txt'), 'question')).toBe('misread')
    expect(readCapture('claude', at('engines/claude/__fixtures__/question-2opt-2.1.339-60x13.txt'), 'question')).toBe('reads')
    // Submitted answers, or a queued message, with no queued line and no opened view: nothing waits on the person.
    expect(readCapture('codex', at('engines/codex/__fixtures__/async-question-answered-0.174.0-100x30.txt'), 'queued')).toBe('misread')
    expect(readCapture('codex', at('engines/codex/__fixtures__/async-question-queued-message-0.175.0-100x30.txt'), 'queued')).toBe('misread')
    expect(readCapture('codex', at('engines/codex/__fixtures__/async-question-opened-0.174.0-100x30.txt'), 'queued')).toBe('reads')
  })

  it('reads a pane as the one thing the watcher rings for: a question over a dialog, and a cut dialog over all', () => {
    // Two real readings on one pane: the watcher takes a question first, rings nothing under a cut dialog, and a
    // dialog before a queued line (QuestionWatcher.tick).
    const queuedFile = 'engines/codex/__fixtures__/async-question-queued-0.174.0-100x30.txt'
    const queued = codexScreen.inspect(text(queuedFile))
    const approval = codexScreen.inspect(text('engines/codex/__fixtures__/codex-0.172.0-approval-100x30.txt'))
    const inspect = vi.spyOn(codexScreen, 'inspect')
    inspect.mockReturnValueOnce({ ...queued, question: approval.question })
    expect(readCapture('codex', at(queuedFile), 'queued')).toBe('misread')
    inspect.mockReturnValueOnce({ ...queued, dialog: 'trust' })
    expect(readCapture('codex', at(queuedFile), 'queued')).toBe('misread')
    const trustFile = 'engines/claude/__fixtures__/trust-2.1.347-100x30.txt'
    const trust = claudeScreen.inspect(text(trustFile))
    const cut = claudeScreen.inspect(text('engines/claude/__fixtures__/question-2opt-2.1.339-60x12.txt'))
    const permission = claudeScreen.inspect(text('lib/__fixtures__/permission-claude.txt'))
    vi.spyOn(claudeScreen, 'inspect').mockReturnValueOnce({ ...trust, question: cut.question })
      .mockReturnValueOnce({ ...trust, question: permission.question })
      .mockReturnValueOnce({ ...trust, question: permission.question })
    expect(readCapture('claude', at(trustFile), 'trust')).toBe('misread')
    expect(readCapture('claude', at(trustFile), 'trust')).toBe('misread')
    expect(readCapture('claude', at(trustFile), 'permission')).toBe('reads')
  })

  it('a pane is never quota and a quota row never a pane\'s kind', () => {
    expect(readCapture('claude', at('engines/claude/__fixtures__/usage-limit-menu-2.1.346-100x30.txt'), 'quota')).toBe('misread')
    expect(readCapture('codex', row('Codex no time'), 'question')).toBe('misread')
    expect(readCapture('codex', row('Codex no time'), 'trust')).toBe('misread')
  })

  it('a path out of cli/src is missing', () => {
    for (const file of ['../package.json', '/etc/hosts', 'lib/../../package.json']) {
      expect(readCapture('claude', at(file), 'permission')).toBe('missing')
    }
  })

  it('a file that does not exist is missing', () => {
    expect(readCapture('claude', at('lib/__fixtures__/no-such-capture.txt'), 'permission')).toBe('missing')
    // A folder is no capture either.
    expect(readCapture('claude', at('lib/__fixtures__'), 'permission')).toBe('missing')
  })

  it('an export or key that names nothing is missing', () => {
    expect(readCapture('claude', { file: 'lib/__fixtures__/noSuchModule.ts', export: 'CLAUDE_ACCOUNT_PROMPT', version: '0.0.0' }, 'account')).toBe('missing')
    expect(readCapture('claude', { file: TAKEOVER, export: 'NO_SUCH_SCREEN', version: '0.0.0' }, 'account')).toBe('missing')
    expect(readCapture('claude', { file: TAKEOVER, export: 'CLAUDE_ACCOUNT_PROMPT', key: 'x', version: '0.0.0' }, 'account')).toBe('missing')
    expect(readCapture('codex', { file: QUOTA, export: 'QUOTA_CASES', version: '0.0.0' }, 'quota')).toBe('missing')
    expect(readCapture('codex', row('No such row'), 'quota')).toBe('missing')
    // A row is one engine's words: another engine's ledger names no row of its own with it.
    expect(readCapture('claude', row('Codex no time'), 'quota')).toBe('missing')
    expect(readCapture('codex', row('Claude weekly limit'), 'quota')).toBe('missing')
    // An export that is neither a screen nor the quota table.
    expect(readCapture('codex', { file: QUOTA, export: 'AT_A', version: '0.0.0' }, 'quota')).toBe('missing')
    // Inherited names are no exports.
    expect(readCapture('claude', { file: TAKEOVER, export: 'toString', version: '0.0.0' }, 'account')).toBe('missing')
    expect(readCapture('claude', { file: 'constructor', export: 'name', version: '0.0.0' }, 'account')).toBe('missing')
  })
})
