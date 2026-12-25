/** An answer to a command's prompt counts for that exact command alone (#6063), on real prompts of both engines. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { stripAnsi } from '../engines/kit/questionPane.js'
import { parseEngineQuestionPane } from '../engines/screens.js'
import { AskQuestionController } from './askQuestion.js'
import { loadOrCreateHookCredential } from './hookAuth.js'
import { maskPaneView } from './paneQuestionMask.js'
import { questionRequestId, type QuestionView } from './questionController.js'
import type { RegisteredSession } from './registry.js'

const PROMPT = {
  claude: readFileSync(new URL('../engines/claude/__fixtures__/permission-ordinary-2.1.357-100x30.txt', import.meta.url), 'utf8'),
  codex: readFileSync(new URL('../engines/codex/__fixtures__/approval-command-ordinary-0.180.0-100x30.txt', import.meta.url), 'utf8'),
}
type Engine = keyof typeof PROMPT
/** The asking every approval here is (#6147): with none known its id is another each time. */
const ASKING = '1766538000000|toolu_1'
/** [engine]'s prompt for [command]: its row, plain, as Codex colours its words one by one. */
const running = (engine: Engine, command: string) => PROMPT[engine].split('\n').map((line) => {
  const row = stripAnsi(line).trimEnd()
  return /^\s*(?:\$ )?touch ordinary\.txt$/.test(row) ? row.replace('touch ordinary.txt', () => command) : line.replaceAll('touch ordinary.txt', () => command)
}).join('\n')
const viewOf = (engine: Engine, command: string) => parseEngineQuestionPane(engine, running(engine, command)) as QuestionView
/** The keys an answer of [label] to [asked]'s prompt presses, with [shown]'s on the screen. */
async function pressed(engine: Engine, asked: string, shown: string, withId: boolean, label = 'No') {
  const keys: string[] = [], view = viewOf(engine, asked)
  const row = view.rows.find((found) => found.label.startsWith(label))!
  const controller = new AskQuestionController({
    getSession: () => ({ sessionId: 's1', agentId: 'a1', engine, active: true }) as RegisteredSession, asking: () => ASKING,
    capture: async () => keys.length ? '' : running(engine, shown), sendText: async () => true,
    sendKey: async (_pane, key) => { keys.push(key); return true }, wait: async () => {},
  })
  await controller.answer({ sessionId: 's1', ...(withId ? { requestId: questionRequestId('s1', view, ASKING) } : {}), answers: { [view.question]: row.label } })
  return keys.length > 0
}
const key = (letter: string) => `sk-ant-api03-${letter.repeat(93)}`

describe.each(['claude', 'codex'] as const)('%s', (engine) => {
  it.each([true, false])('an answer goes in for its own command, with its request id: %s', async (withId) => {
    for (const label of ['Yes', 'No']) expect(await pressed(engine, 'rm -r Docs', 'rm -r Docs', withId, label)).toBe(true)
  })

  it.each([['capitals', 'rm -r Docs', 'rm -r docs'], ['spaces', "rm 'a  b'", "rm 'a b'"], ['its last dots', 'ls .', 'ls ..']])(
    'not for one that differs only in %s', async (_what, asked, shown) => {
      for (const withId of [true, false]) for (const label of ['Yes', 'No']) expect(await pressed(engine, asked, shown, withId, label), `id ${withId}, ${label}`).toBe(false)
    })

  // The line a timer stands on is left out of what the dialog is told by, so nothing else on the card tells these apart.
  it.each([['', ''], [' (30s)', ' with a time on its line']])('nor for one that differs only in what is masked%s', async (more) => {
    const [asked, shown] = ['A', 'B'].map((letter) => `use ${key(letter)}${more}`)
    expect(viewOf(engine, asked).question).toBe(viewOf(engine, shown).question)
    expect(await pressed(engine, asked, shown, true)).toBe(false)
    expect(await pressed(engine, asked, asked, true)).toBe(true)
  })

  it('the command on the screen is the one asked about', () => {
    expect(viewOf(engine, 'rm -r Docs').command).toBe('rm -r Docs')
  })

  it('what tells two approvals apart says nothing of them, and is each one\'s own', () => {
    const marks = ['ls', 'rm -r Docs', `use ${key('A')}`, `use ${key('B')}`].map((command) => viewOf(engine, command).mark)
    for (const mark of marks) expect(mark).toMatch(/^[0-9a-f]{8}$/)
    expect(new Set(marks).size).toBe(marks.length)
    expect(viewOf(engine, 'ls').mark).toBe(marks[0])
  })

  it('its mark is another process\'s own where this computer\'s secret can\'t be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const here = viewOf(engine, 'ls').mark
    vi.resetModules()
    const again = (await import('../engines/screens.js')).parseEngineQuestionPane(engine, running(engine, 'ls')) as QuestionView
    expect(again.mark).toMatch(/^[0-9a-f]{8}$/)
    expect(again.mark).not.toBe(here)
  })
})

// The daemon updates itself while an approval waits (#6147): the one still open is the one told, the same words asked again
// while it was down are another.
describe.each(['claude', 'codex'] as const)('%s, over a restart of the daemon', (engine) => {
  let dataDir: string
  beforeAll(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'exact-command-'))
    loadOrCreateHookCredential(dataDir)
    vi.stubEnv('ADAPTER_DATA_DIR', dataDir)
  })
  afterAll(() => { vi.unstubAllEnvs(); vi.resetModules(); rmSync(dataDir, { recursive: true, force: true }) })

  const at = (record: object) => JSON.stringify({ timestamp: '2026-12-24T01:00:00.000Z', ...record })
  const go = at(engine === 'claude' ? { type: 'user', message: { role: 'user', content: 'go' } } : { type: 'event_msg', payload: { type: 'user_message', message: 'go' } })
  const call = (id: string) => at(engine === 'claude'
    ? { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'rm -r Docs' } }], stop_reason: 'tool_use' } }
    : { type: 'response_item', payload: { type: 'function_call', call_id: id, name: 'exec_command', arguments: '{"cmd":"rm -r Docs"}' } })
  const result = (id: string) => at(engine === 'claude'
    ? { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }
    : { type: 'response_item', payload: { type: 'function_call_output', call_id: id, output: 'ok' } })
  /** A daemon started now, over [records] and the prompt for [command] drawn: the id it tells it by, and the keys an answer presses. */
  const daemon = async (records: string[], command = 'rm -r Docs') => {
    vi.resetModules()
    const screens = await import('../engines/screens.js'), controllers = await import('./askQuestion.js')
    const { live } = engine === 'claude' ? await import('../engines/claude/live.js') : await import('../engines/codex/live.js')
    const parser = live.create({ engine, codexHome: undefined })
    for (const record of records) parser.ingest(record)
    const view = screens.parseEngineQuestionPane(engine, running(engine, command)) as QuestionView
    const asking = () => parser.snapshot().asking
    const answer = async (requestId: string) => {
      const keys: string[] = []
      const controller = new controllers.AskQuestionController({
        getSession: () => ({ sessionId: 's1', agentId: 'a1', engine, active: true }) as RegisteredSession, asking,
        capture: async () => keys.length ? '' : running(engine, command), sendText: async () => true,
        sendKey: async (_pane, key) => { keys.push(key); return true }, wait: async () => {},
      })
      const said = await controller.answer({ sessionId: 's1', requestId, answers: { [view.question]: view.rows[0].label } })
      return { said, keys }
    }
    return { id: controllers.questionRequestId('s1', view, asking()), answer }
  }
  const OPEN = [go, call('a'), result('a'), call('b')]

  it('a permission still open keeps its id, and an answer sent before goes into it', async () => {
    const before = await daemon(OPEN), after = await daemon(OPEN)
    expect(after.id).toBe(before.id)
    expect(await after.answer(before.id)).toEqual({ said: { ok: true }, keys: [expect.any(String)] })
  })

  it('the same words asked again while it was down have another id, and an answer to the one before types nothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const before = await daemon(OPEN), after = await daemon([...OPEN, result('b'), call('c')])
    expect(after.id).not.toBe(before.id)
    expect(await after.answer(before.id)).toEqual({ said: expect.objectContaining({ ok: false, error: 'STALE_QUESTION' }), keys: [] })
    expect((await after.answer(after.id)).said).toEqual({ ok: true })
  })

  it('another command has another id, and one whose turn is not read whole has a new one each time', async () => {
    expect((await daemon(OPEN, 'rm -r docs')).id).not.toBe((await daemon(OPEN)).id)
    const cut = [...OPEN, '{"type":"us']
    expect((await daemon(cut)).id).not.toBe((await daemon(cut)).id)
  })
})

/** A tool's prompt, whose words Harness shows no command of, with [args] for its own. */
const TOOL = {
  claude: [readFileSync(new URL('../engines/claude/__fixtures__/permission-mcp-2.1.357-100x30.txt', import.meta.url), 'utf8'), /^ version: "1\.2\.0"$/, ' '],
  codex: [readFileSync(new URL('../engines/codex/__fixtures__/mcp-tool-approval-0.178.0-100x30.txt', import.meta.url), 'utf8'), /^ {2}version: 1\.2\.0$/, '  '],
} as const
const tool = (engine: Engine, args: string[]) => {
  const [screen, at, indent] = TOOL[engine]
  return screen.split('\n').flatMap((line) => at.test(stripAnsi(line).trimEnd()) ? args.map((arg) => `${indent}${arg}`) : [line]).join('\n')
}
const idOf = (engine: Engine, screen: string) => questionRequestId('s1', parseEngineQuestionPane(engine, screen) as QuestionView, ASKING)

describe.each(['claude', 'codex'] as const)('a tool\'s prompt of %s', (engine) => {
  const many = Array.from({ length: 16 }, (_, i) => `arg${i}: ${i}`)
  it.each([['a row with a time on it', ['cmd: ls (1s)'], ['cmd: rm -r Docs (1s)']], ['spaces', ["cmd: rm 'a  b'"], ["cmd: rm 'a b'"]],
    ['a row far over its choices', ['cmd: ls', ...many], ['cmd: rm -r Docs', ...many]], ['a no-break space', ['cmd: rm a b'], ['cmd: rm a\u00a0b']]])(
    'is another when it differs in %s', (_what, one, other) => {
      expect(idOf(engine, tool(engine, one))).not.toBe(idOf(engine, tool(engine, other)))
      expect(idOf(engine, tool(engine, one))).toBe(idOf(engine, tool(engine, one)))
    })

  it('is the same with its cursor on another choice, and with other words over it', () => {
    const screen = tool(engine, ['cmd: ls']), rows = screen.split('\n').map((line) => stripAnsi(line))
    const first = rows.findLastIndex((line) => /^\s*[❯›] 1\. /.test(line))
    const moved = rows.map((line, i) => i === first ? line.replace(/[❯›]/, ' ') : /^\s*2\. /.test(line) && i > first ? line.replace(/ (\s*)2\./, (_all, more: string) => `${more.slice(1)}❯ 2.`) : line)
    expect(moved.join('\n')).not.toBe(rows.join('\n'))
    expect(idOf(engine, moved.join('\n'))).toBe(idOf(engine, rows.join('\n')))
    expect(idOf(engine, ['words above', ...rows].join('\n'))).toBe(idOf(engine, rows.join('\n')))
  })
})

it('a plan ready to run is another when a row of the plan differs', () => {
  const frame = '─'.repeat(60)
  const plan = (row: string) => [frame, ' Ready to code?', '', " Here is Claude's plan:", '╌'.repeat(60), ` ${row}`, ...Array.from({ length: 14 }, (_, i) => ` step ${i}`), '╌'.repeat(60), '',
    frame, ' Claude has written up a plan and is ready to execute. Would you like to proceed?', '', ' ❯ 1. Yes, and use auto mode', '   2. Yes, manually approve edits', '   3. No, keep planning', '', ' esc to cancel'].join('\n')
  expect(idOf('claude', plan('Remove Docs'))).toBe(idOf('claude', plan('Remove Docs')))
  expect(idOf('claude', plan('Remove Docs'))).not.toBe(idOf('claude', plan('Remove docs')))
})

it('a question of yes and no with boxes to tick is the same as they are ticked', () => {
  const boxes = (first: string) => ['─'.repeat(60), ' ☐ Checks', '', ' Which ones?', '', `❯ 1. [${first}] Yes, the fast ones`, '  2. [ ] No slow ones', '  3. [ ] Type something', '',
    ' Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n')
  expect(parseEngineQuestionPane('claude', boxes('✔'))).toMatchObject({ multi: true })
  expect(idOf('claude', boxes('✔'))).toBe(idOf('claude', boxes(' ')))
})

it('an approval of any other engine is told by what is masked in it, a choice too', () => {
  const view = (letter: string, where: 'question' | 'label'): QuestionView => ({ kind: 'question', permission: true, multi: false, typeRow: null,
    question: where === 'question' ? `Approve Shell: use ${key(letter)}` : 'Approve Shell: use it', rows: [{ number: '1', label: where === 'label' ? `Yes, and always ${key(letter)}` : 'Yes', checked: false }, { number: '2', label: 'No', checked: false }] })
  for (const where of ['question', 'label'] as const) {
    const [one, other] = ['A', 'B'].map((letter) => maskPaneView(view(letter, where), '', null) as QuestionView)
    expect([one.question, one.rows]).toEqual([other.question, other.rows])
    expect(JSON.stringify(one)).not.toContain(key('A'))
    expect(questionRequestId('s1', one, ASKING)).not.toBe(questionRequestId('s1', other, ASKING))
  }
})

describe('Claude Code\'s countdown', () => {
  const screen = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${name}-2.1.347-100x30.txt`, import.meta.url), 'utf8')
  it('changes nothing as it ticks, also where a longer time wraps its words elsewhere', () => {
    const id = idOf('claude', screen('autoblock'))
    expect(idOf('claude', screen('autoblock-ticked'))).toBe(id)
    const longer = stripAnsi(screen('autoblock')).replace(/in 2:00, to avoid holding up an unattended *\n( *)session/, 'in 12:00, to avoid holding up an\n$1unattended session')
    expect(longer).toContain('in 12:00')
    expect(idOf('claude', longer)).toBe(id)
  })

  it('changes nothing in a dialog with no dashed rule either', () => {
    const bare = (name: string) => screen(name).split('\n').filter((line) => !stripAnsi(line).startsWith('╌')).join('\n')
    expect(idOf('claude', bare('autoblock-ticked'))).toBe(idOf('claude', bare('autoblock')))
  })

  it('is no other row\'s: a command that says such words differs by its time', () => {
    const says = (time: string) => viewOf('claude', `⚠ Claude Code will automatically block this request in ${time}, ok`).mark
    expect(says('1:55')).not.toBe(says('2:55'))
  })
})
