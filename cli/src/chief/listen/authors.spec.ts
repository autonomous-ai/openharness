/** Each mark as Harness itself makes it, so a mark that changes fails here before it passes for the person's words. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { stillOn } from '../../accounts/askByLabel.js'
import { clarifyText, replyText } from '../../cable/noticeReply.js'
import { note, rendered, type Message } from '../../messages/model.js'
import { toldText } from '../../messages/tell.js'
import { READY_LINE, STOPPED_LINE } from '../../services/agentBrowser/notices.js'
import { authorOf } from './authors.js'

const message: Message = { id: 'm1a2b3c4', tabId: 't', text: 'merge it', at: 1, to: [], from: { machineId: 'm', agentId: 'a', name: 'web (1a2b)', engine: 'claude', machine: 'Mac 2' } }
const card = { id: 'n12', line: 'Ship it tonight?', at: 0 }
const paste = (text: string): string => `<pasted_content id="8c0c">\n${text}\n</pasted_content>`
const source = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
/** What an account that is switched says to its agent (accounts/switcher.ts): to go on, and what became of its commands. */
const SWITCHER = source('../../accounts/switcher.ts')
const [GO_ON, MAY_HAVE] = ['MESSAGE', 'MAY_HAVE_STOPPED'].map((name) => new RegExp(`^const ${name} = '(.+)'$`, 'm').exec(SWITCHER)![1]!) as [string, string]
const ENDED = 'The switch stopped your background commands: `npm run dev` (still running), +2. Start again the ones you still need.'
/** What the dial's two buttons ask an agent. */
const ASKS = [...source('../../cable/cableSession.ts').matchAll(/^ {2}(?:status|needs): (["'])(.+)\1,$/gm)].map(([, , text]) => text)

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
    ['an account that is switched', GO_ON],
    ['and its commands', `${GO_ON} ${ENDED}`],
    ['and commands that nobody could count', `${GO_ON} ${MAY_HAVE}`],
    ['its commands alone, where it had nothing to go on with', ENDED],
    ['those that nobody could count alone', MAY_HAVE],
    ['a comment on an artifact', '[Artifact comment sent to Claude]\nmake it blue'],
    ['its browser is ready', READY_LINE],
    ['its browser was stopped', STOPPED_LINE],
    ['the dial\'s button for where things stand', ASKS[0]],
    ['the dial\'s button for what needs them', ASKS[1]],
    ['the orchestrator', '[Orchestrator update]\nThe menu is done.'],
  ])('%s', (_name, text) => { for (const typed of [text, paste(text)]) expect(authorOf(typed)).toMatchObject({ from: 'other', program: true }) })

  it('has the words of the dial and of the orchestrator as they write them', () => {
    expect(ASKS).toHaveLength(2)
    expect(source('../../orchestrator/service.ts')).toContain('`[Orchestrator update]\\n${message.text}`')
  })

  it('has the words of a switch as it writes them, and the person\'s that begin like them stay theirs', () => {
    expect(SWITCHER).toContain('`The switch stopped your background commands: ${')
    for (const text of ['Continue where you left off.', 'Continue where you left off. Use the blue paint.', 'The switch stopped working, look at it', 'continue']) expect(authorOf(text)).toEqual({ from: 'person', text })
  })

  // The Swarm was deleted on 2026-11-13; what it typed stays in the histories of its agents.
  it.each([
    'You are participating in a shared Super Tab conversation (0123456789abcdef01234567). Other humans and agents see messages posted there.\nKim: make it blue',
    'In the project chat of Shop (conversation project-0123456789ab).\nKim: make it blue', 'In task #12 "Button edge", step "Review" (conversation 0123456789abcdef01234567).\nRead it.', 'In conversation 0123456789abcdef01234567.\nRead it.',
    'A decision asked in this conversation was answered. Read the answer with: harness super-tab decisions --answered', 'A decision asked in this conversation waited 24 hours, so it was left to the PM, who took its recommended option.',
    'Harness updated your swarm-tools skill. Before your next step, read "/skills/a.md" again and work by it.', 'Harness updated your built-in swarm-lead skill.',
    'You are now this project\'s Reviewer. Harness updated your swarm-tools skill. Before your next step, read "/a.md" and "/b.md" again and work by them.',
    'The project\'s instructions changed: Reviews run on two computers. Before your next step, read "/a.md" again and work by it.',
  ])('the Swarm: %s', (text) => { expect(authorOf(text)).toMatchObject({ from: 'other', program: true }) })

  it('has Change agent\'s words as the app writes them', () => {
    expect(readFileSync(new URL('../../../../desktop/lib/state/agent_handoff_file.dart', import.meta.url), 'utf8')).toContain("'Context handoff: you are taking over this project from $sourceLabel. '")
  })
})

it.each(['Continuing goal: ship the beta', 'Continuing: tests fail', 'Continuing', '[Request interrupted by user]', '[Request interrupted by user for tool use]',
  'Your claude.ai usage limit has reset. Continue where you left off.'])('takes a notice for Harness\'s: %s', (text) => { expect(authorOf(text)).toEqual({ from: 'harness', text }) })

describe('the person\'s own words', () => {
  it.each([
    'fix the login', 'continue', '/goal ship the beta', 'Continuing with the plan, use Postgres', 'look at [m1a2b3c4 from web · Codex · Mac 2] and answer it',
    'why did it say "[from web · Codex · Mac 2, the harness that started you"?', '[ ] todo: check the build', '<div> is not closed', 'Still on it: go on.',
    'Your browser is slow, start it again', 'Your person stopped your browser. Why?', 'Status update: where are we?', 'What needs me right now?', 'In the project chat of the shop they want it blue', 'In conversation 12 you said blue',
    'A decision asked for yesterday is still open', 'Harness updated your skill, read it again', 'The project\'s instructions changed, read them again', 'anh muốn bản này lên tối nay',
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
