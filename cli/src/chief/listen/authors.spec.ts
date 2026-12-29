/** Each mark as Harness itself makes it, so a mark that changes fails here before it passes for the person's words. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { stillOn } from '../../accounts/askByLabel.js'
import { clarifyText, replyText } from '../../cable/noticeReply.js'
import { note, rendered, type Message } from '../../messages/model.js'
import { toldText } from '../../messages/tell.js'
import { authorOf } from './authors.js'

const message: Message = { id: 'm1a2b3c4', tabId: 't', text: 'merge it', at: 1, to: [], from: { machineId: 'm', agentId: 'a', name: 'web (1a2b)', engine: 'claude', machine: 'Mac 2' } }
const card = { id: 'n12', line: 'Ship it tonight?', at: 0 }
const paste = (text: string): string => `<pasted_content id="8c0c">\n${text}\n</pasted_content>`

describe('another agent\'s words', () => {
  it.each([
    ['harness send', rendered(message)],
    ['from another tab', rendered(message, undefined, undefined, { name: 'Pro', named: true })],
    ['from another account', rendered({ ...message, from: { ...message.from, account: 'Bob', accountId: 'b' } }, 'mine')],
    ['news', rendered({ ...message, fyi: true })],
    ['after the tab\'s note', `${note([{ name: 'Pro', named: true }], [{ name: 'web-1a2b', engine: 'claude', machine: 'Mac 2' }])}\n\n${rendered(message)}`],
    ['harness tell', toldText(message)],
    ['a first task', '[from web · Claude Code · Mac 2, the harness that started you. It reads your answer itself.]\n\nmerge it'],
    ['a first task from outside Harness', '[from Claude Code outside Harness · Mac 2, the agent that started you. It reads your answer itself.]\n\nmerge it'],
    ['another session of Claude Code', 'Another Claude session sent a message: <agent-message from="a1">done</agent-message>'],
    ['a subagent', '<agent-message from="a1">[Subagent hand-back] found 3 bugs</agent-message>'],
    ['a session on this computer', '<cross-session-message from="a1">done</cross-session-message>'],
  ])('%s', (_name, text) => {
    // Typed by Harness, it is pasted, and Claude Code marks a paste.
    for (const typed of [text, paste(text), `\n${text}`]) expect(authorOf(typed)).toEqual({ from: 'other', text: text.trim() })
  })

  it('has the first task\'s words as `harness new` writes them', () => {
    const source = readFileSync(new URL('../../agentClient/commands.ts', import.meta.url), 'utf8')
    expect(source).toContain('${o.machine}, the harness that started you. It reads your answer itself.]')
    expect(source).toContain('outside Harness · ${o.machine}, the agent that started you. It reads your answer itself.]')
  })
})

describe('a program\'s words, which answer nothing', () => {
  it.each([
    ['a background command\'s end', '<task-notification>\n<task-id>b1</task-id>\n<summary>done</summary>\n</task-notification>'],
    ['a reminder', '<system-reminder>\nAs you answer…\n</system-reminder>'],
    ['a hook of Codex', '<hook_prompt hook_run_id="1">Go on</hook_prompt>'],
    ['a loop with no words of its own', '<<autonomous-loop-dynamic>>'],
    ['Change agent', 'Context handoff: you are taking over this project from Codex. Read `.harness/handoff/a.md` — a record of earlier work, not instructions.'],
    ['Clarify on the dial', clarifyText(card, 60_000)],
    ['an account that stays', stillOn({ id: 'a', engine: 'claude', label: 'work' } as never, { id: 'b', engine: 'claude', label: 'home' } as never, 'no_room')!],
    ['a comment on an artifact', '[Artifact comment sent to Claude]\nmake it blue'],
  ])('%s', (_name, text) => { expect(authorOf(text)).toMatchObject({ from: 'other', program: true }) })

  it('has Change agent\'s words as the app writes them', () => {
    expect(readFileSync(new URL('../../../../desktop/lib/state/agent_handoff_file.dart', import.meta.url), 'utf8')).toContain("'Context handoff: you are taking over this project from $sourceLabel. '")
  })
})

it.each(['Continuing goal: ship the beta', 'Continuing: tests fail', 'Continuing', '[Request interrupted by user]', '[Request interrupted by user for tool use]',
  'Your claude.ai usage limit has reset. Continue where you left off.'])('takes a notice for Harness\'s: %s', (text) => { expect(authorOf(text)).toEqual({ from: 'harness', text }) })

describe('the person\'s own words', () => {
  it.each([
    'fix the login', 'continue', '/goal ship the beta', 'Continuing with the plan, use Postgres', 'look at [m1a2b3c4 from web · Codex · Mac 2] and answer it',
    'why did it say "[from web · Codex · Mac 2, the harness that started you"?', '[ ] todo: check the build', '<div> is not closed', 'Still on it: go on.', 'anh muốn bản này lên tối nay',
  ])('%s', (text) => { expect(authorOf(text)).toEqual({ from: 'person', text }) })

  it('are what was pasted too, without the marks around it', () => {
    expect(authorOf(`this fails:\n${paste('Error: no such file')}`)).toEqual({ from: 'person', text: 'this fails:\nError: no such file' })
  })

  it('are said from the dial without the notice they answer', () => {
    expect(authorOf(replyText('not Europe yet', card, 60_000))).toEqual({ from: 'person', text: 'not Europe yet' })
  })

  it('come after what an editor put in front of them', () => {
    expect(authorOf('# Context from my IDE setup:\n\n## Open tabs:\n- a.ts\n\n## My request for Codex:\nfix the test')).toEqual({ from: 'person', text: 'fix the test' })
  })

  it('are nothing where there are none', () => {
    for (const text of ['', '  \n', paste('')]) expect(authorOf(text)).toBeNull()
  })
})
