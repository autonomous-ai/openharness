import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { HistoryEvent } from '../../../agentClient/model.js'
import { copilotOwnLine, lineTime, museOwnStream } from '../../../lib/transcriptReader.js'
import { saidIn, type Said } from '../history.js'
import { historyOf, Lines, OPEN_BYTES, OPEN_LINES, timeOf } from './lines.js'

const NOW = Date.parse('2026-12-30T09:00:00.000Z'), src = join(import.meta.dirname, '../../..')
const rows = (all: unknown[]): string[] => all.map((row) => JSON.stringify(row))
const at = (s: number): string => new Date(NOW + s * 1000).toISOString()

/** The whole file as the history reader has it, without a line for a command. */
function whole(engine: string, lines: string[], session = 's'): { said: Said[]; standing?: unknown } {
  const own = lines.filter((line) => (engine === 'muse' ? museOwnStream(line, session) : engine === 'copilot' ? copilotOwnLine(line) : engine !== 'claude' || (JSON.parse(line) as { isSidechain?: boolean } | null)?.isSidechain !== true))
  const { said, standing } = saidIn(historyOf(engine)!(own) as HistoryEvent[], NOW, engine === 'claude', true)
  return { said: said.filter(({ from }) => from !== 'tool'), standing }
}
function read(engine: string, lines: string[], session = 's'): { said: Said[]; standing?: unknown; reader: Lines } {
  const reader = new Lines(engine, () => NOW, session)
  return { said: lines.flatMap((line, i) => reader.read(line, i)), standing: reader.standing, reader }
}
const words = (said: Said[]): string[] => said.map(({ from, text }) => `${from}: ${text}`)

const asks = { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] }] }
const answered = 'User has answered your questions: "Which colour?"="Red". You can now continue.'
const refused = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\nuse the saw instead"

let uuid = 0
const record = (type: string, message: object, more: object = {}): object => ({ type, uuid: `u${++uuid}`, timestamp: at(uuid), message, ...more })
const typed = (content: string, more: object = {}): object => record('user', { role: 'user', content }, more)
const agent = (...content: object[]): object => record('assistant', { id: `m${uuid}`, role: 'assistant', content })
const says = (text: string): object => agent({ type: 'text', text })
const use = (id: string, name = 'Bash', input: object = { command: id }): object => ({ type: 'tool_use', id, name, input })
const back = (id: string, content = 'done', more: object = {}): object => record('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...more }] })
const hook = (condition: string): object => ({ type: 'attachment', uuid: `u${++uuid}`, timestamp: at(uuid), attachment: { type: 'goal_status', met: false, condition } })
const blocked = (blockingError: string): object => ({ type: 'attachment', uuid: `u${++uuid}`, timestamp: at(uuid), attachment: { type: 'hook_blocking_error', hookEvent: 'Stop', blockingError: { blockingError } } })
const AUTO_FIX = 'The dev server is running but the app has an error: the shed fell down'

const codex = (type: string, payload: object): object => ({ timestamp: at(++uuid), type, payload })
const goal = (objective: string): object => codex('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<codex_internal_context source="goal">\n<objective>${objective}</objective>\n</codex_internal_context>` }] })
const pi = (id: string, message: object): object => ({ type: 'message', id, timestamp: at(++uuid), message })
const grok = (update: object): object => ({ timestamp: Math.floor(NOW / 1000), method: 'session/update', params: { sessionId: 's', update } })
const agy = (type: string, more: object): object => ({ step_index: ++uuid, source: 'MODEL', type, status: 'DONE', created_at: at(uuid), ...more })
const copilot = (type: string, data: object, more: object = {}): object => ({ type, data, id: `e${++uuid}`, timestamp: at(uuid), ...more })
const muse = (event: object, stream = 's'): object => ({ stream: { id: stream }, recorded_at: NOW * 1000, payload: { kind: 'run', event } })

/** Of every engine, and what each has of its own that a line alone does not tell. */
const made: Record<string, Record<string, string[]>> = {
  claude: {
    'a day of it': rows([
      typed('Plan the shed'), agent({ type: 'thinking', thinking: 'The wood is here, now the plan.', signature: 's' }),
      agent(use('p1', 'ExitPlanMode', { plan: 'Cut, then paint.' })), back('p1', 'User has approved your plan. You can now start coding.'),
      says('Three at once.'), agent(use('x1')), agent(use('x2')), agent(use('x3', 'AskUserQuestion', asks)),
      back('x2'), back('x1', refused, { is_error: true }), back('x3', answered),
      { type: 'system', subtype: 'compact_boundary', uuid: 'c', timestamp: at(0), compactMetadata: { trigger: 'auto' } },
      typed('This session is being continued from a previous conversation. A shed.', { isCompactSummary: true }),
      says('On with the saw.'), agent(use('y1')), typed('and the door too'), back('y1'), says('Shed and door are done.')]),
    'calls of one line that end apart': rows([agent({ type: 'text', text: 'Both.' }, use('a'), use('b', 'AskUserQuestion', asks), use('c')), back('c'), back('a'), says('One left.'), back('b', answered), says('All ended.')]),
    'one call that never ends, among others': rows([agent(use('stuck')), agent(use('a')), back('a'), says('On.'), agent(use('b', 'AskUserQuestion', asks)), back('b', answered)]),
    'the hidden auto-fix sequence': rows([
      typed('Build it'), says('Built.'), typed(AUTO_FIX), says('hidden one'), agent(use('f')), back('f'), says('hidden two'),
      typed('And the door?'), says('The door is next.')]),
    'the same, with a call open since before it': rows([agent(use('o', 'AskUserQuestion', asks)), typed(AUTO_FIX), says('hidden'), back('o', answered), says('hidden too'), typed('Go on'), says('Yes.')]),
    'a pass a hook goes on with, said once': rows([says('Done.'), hook('the shed stands'), { type: 'progress', uuid: 'q' }, blocked('the shed leans'), says('It stands now.'), blocked('the shed leans'), says('It really does.')]),
  },
  codex: {
    'a question answered, words between': rows([
      codex('session_meta', { id: 's', cwd: '/w' }), codex('event_msg', { type: 'user_message', message: 'Paint the shed' }),
      codex('response_item', { type: 'function_call', name: 'request_user_input', call_id: 'k1', arguments: JSON.stringify(asks) }),
      codex('event_msg', { type: 'agent_message', message: 'While you think, I sand it.' }),
      codex('response_item', { type: 'function_call_output', call_id: 'k1', output: JSON.stringify({ answers: { q: { answers: ['Red'] } } }) }),
      codex('event_msg', { type: 'agent_message', message: 'The shed is red.' })]),
    'a goal, which only its first time is the person\'s': rows([
      goal('paint it all'), codex('event_msg', { type: 'agent_message', message: 'One wall.' }), goal('paint it all'),
      codex('event_msg', { type: 'agent_message', message: 'Two walls.' }), goal('paint it all'), goal('now the roof'), goal('now the roof')]),
  },
  cursor: { 'words and a call': rows([
    { role: 'user', message: { content: [{ type: 'text', text: '<timestamp>now</timestamp>\n<user_query>\nPaint the shed\n</user_query>' }] } },
    { role: 'assistant', message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'Shell', input: { command: 'ls' } }] } },
    { role: 'assistant', message: { content: [{ type: 'text', text: 'It is red.' }] } }]) },
  grok: { 'words and a call': rows([
    grok({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Paint the shed' } }), grok({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Looking.' } }),
    grok({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'run_terminal_cmd', rawInput: { command: 'ls' } }), grok({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'run_terminal_cmd', rawInput: { command: 'pwd' } }),
    grok({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' }), grok({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }),
    grok({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'It is red.' } })]) },
  agy: { 'calls answered in their order': rows([
    agy('USER_INPUT', { source: 'USER', content: '<USER_REQUEST>Paint the shed</USER_REQUEST>' }),
    agy('PLANNER_RESPONSE', { content: 'Two at once.', tool_calls: [{ name: 'run_command', args: { CommandLine: 'one' } }, { name: 'run_command', args: { CommandLine: 'two' } }] }),
    agy('RUN_COMMAND', { content: 'first' }), agy('PLANNER_RESPONSE', { content: 'One more.', tool_calls: [{ name: 'run_command', args: { CommandLine: 'three' } }] }),
    agy('RUN_COMMAND', { content: 'second' }), agy('RUN_COMMAND', { content: 'third' }), agy('PLANNER_RESPONSE', { content: 'It is red.' })]) },
  copilot: { 'its own, and not what a sub-agent or a skill says in the same file': rows([
    copilot('user.message', { content: 'Paint the shed' }), copilot('user.message', { content: 'a skill speaks', source: 'skill-paint' }),
    copilot('assistant.message', { content: 'a sub-agent speaks' }, { agentId: 'sub' }), copilot('tool.execution_start', { toolCallId: 't', toolName: 'bash', arguments: { command: 'ls' } }),
    copilot('assistant.message', { content: 'Looking.' }), copilot('tool.execution_complete', { toolCallId: 't', success: true, result: { content: 'a shed' } }),
    copilot('assistant.message', { content: 'It is red.' })]) },
  pi: { 'words and a call': rows([
    { type: 'session', id: 's', timestamp: at(0), cwd: '/w' }, pi('a', { role: 'user', content: [{ type: 'text', text: 'Paint the shed' }] }),
    pi('b', { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'toolCall', id: 't', name: 'bash', arguments: { command: 'ls' } }], stopReason: 'toolUse' }),
    pi('c', { role: 'toolResult', toolCallId: 't', toolName: 'bash', content: [{ type: 'text', text: 'a shed' }], isError: false }),
    pi('d', { role: 'assistant', content: [{ type: 'text', text: 'It is red.' }], stopReason: 'stop' })]) },
  commandcode: { 'a question answered': rows([
    pi('a', { role: 'user', content: [{ type: 'text', text: 'Paint the shed' }], meta: { source: 'user' } }),
    pi('b', { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't', name: 'ask_user_question', input: asks }], meta: { source: 'model' } }),
    pi('c', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: answered }], meta: { source: 'tool' } }),
    pi('d', { role: 'assistant', content: [{ type: 'text', text: 'It is red.' }], meta: { source: 'model' } })]) },
  muse: { 'its own stream, and not a sub-agent\'s in the same file': rows([
    muse({ kind: 'started', prompt: 'Paint the shed' }), muse({ kind: 'assistant_message_committed', text: 'another speaks' }, 'other'),
    muse({ kind: 'assistant_tool_calls_committed', tool_calls: [{ call_id: 'a', name: 'bash', args: '{}' }, { call_id: 'b', name: 'bash', args: '{}' }] }),
    muse({ kind: 'tool_result_batch_committed', results: [{ tool_call_id: 'b', text: 'ok' }] }), muse({ kind: 'assistant_message_committed', text: 'Looking.' }),
    muse({ kind: 'tool_result_batch_committed', results: [{ tool_call_id: 'a', text: 'ok' }] }), muse({ kind: 'assistant_message_committed', text: 'It is red.' })]) },
  amp: { 'a prompt its turn\'s end repeats': rows([
    { t: 'session', threadId: 'T', cwd: '/w' }, { t: 'turn_start', message: 'Paint the shed' }, { t: 'tool_call', id: 't', tool: 'shell_command', input: { command: 'ls' } },
    { t: 'tool_result', id: 't', tool: 'shell_command', status: 'done', output: 'a shed' }, { t: 'text', text: 'It is red.' }, { t: 'turn_end', message: 'Paint the shed', status: 'done' },
    { t: 'turn_start', message: 'And the door' }, { t: 'text', text: 'Red too.' }, { t: 'turn_end', message: 'And the door', status: 'done' }]) },
}
made.omp = made.pi

const recorded = (dir: string, engine: string, name: RegExp): Array<[string, string, string[]]> => (existsSync(join(src, dir)) ? readdirSync(join(src, dir)) : [])
  .filter((one) => name.test(one)).map((one) => [engine, one, readFileSync(join(src, dir, one), 'utf8').split('\n').filter((line) => line.trim())])
const samples = [
  ...Object.entries(made).flatMap(([engine, all]) => Object.entries(all).map(([name, lines]): [string, string, string[]] => [engine, name, lines])),
  ...recorded('engines/claude/__fixtures__', 'claude', /\.jsonl$/), ...recorded('lib/__fixtures__', 'claude', /^(claude|transcript)-.*\.jsonl$/),
  ...recorded('accounts/__fixtures__/stops', 'claude', /^claude-.*\.jsonl$/), ...recorded('accounts/__fixtures__/stops', 'codex', /^codex-.*\.jsonl$/), ...recorded('engines/codex/__fixtures__', 'codex', /\.jsonl$/),
  ...['amp', 'muse', 'copilot', 'omp', 'grok', 'agy'].flatMap((engine) => recorded('lib/__fixtures__', engine, new RegExp(`^${engine}-.*\\.jsonl$`))),
]

describe('a conversation read line by line', () => {
  it('has every engine that keeps a file, and the recorded samples', () => {
    expect(Object.keys(made).sort()).toEqual(['agy', 'amp', 'claude', 'codex', 'commandcode', 'copilot', 'cursor', 'grok', 'muse', 'omp', 'pi'])
    expect(samples.length).toBeGreaterThan(50)
    for (const [engine, all] of Object.entries(made)) for (const lines of Object.values(all)) expect(whole(engine, lines).said.length, engine).toBeGreaterThan(1)
  })

  it.each(samples)('is what the whole file says: %s, %s', (engine, _, lines) => {
    // Muse's sample names its own stream in its first record.
    const session = engine === 'muse' ? /"stream"\s*:\s*\{[^{}]*"id"\s*:\s*"([^"]+)"/.exec(lines[0])?.[1] ?? 's' : 's'
    expect(read(engine, lines, session).said).toEqual(whole(engine, lines, session).said)
    // What it stands at too, after every line of it.
    const reader = new Lines(engine, () => NOW, session)
    // Antigravity's calls have no id: its reader counts them.
    const call = (standing: unknown): unknown => (engine === 'agy' && standing ? { ...standing, id: '' } : standing)
    lines.forEach((line, i) => {
      reader.read(line, i)
      if (lines.length < 80) expect(call(reader.standing)).toEqual(call(whole(engine, lines.slice(0, i + 1), session).standing))
    })
  })

  it('has a prompt that Amp queued told as its turn ends: only there is it said', () => {
    const lines = rows([{ t: 'thinking', text: 'hm' }, { t: 'text', text: 'It is red.' }, { t: 'turn_end', message: 'Paint the shed', status: 'done' }])
    expect(words(whole('amp', lines).said)).toEqual(['person: Paint the shed', 'agent: It is red.'])
    expect(words(read('amp', lines).said)).toEqual(['agent: It is red.', 'person: Paint the shed'])
  })

  it('has a prompt that Amp queued told whole and once, whatever call is still open', () => {
    const reader = new Lines('amp', () => NOW, 's'), lines = rows([
      { t: 'tool_call', id: 'a', tool: 'shell_command', input: { command: 'ls' } }, { t: 'text', text: 'It is red.' }, { t: 'turn_end', message: 'Paint the shed', status: 'done' }, { t: 'text', text: 'And on.' }])
    expect(lines.map((line, i) => [words(reader.read(line, i)), reader.hasCalled])).toEqual([[[], true], [['agent: It is red.'], false], [['person: Paint the shed'], false], [['agent: And on.'], false]])
  })

  it('has no word of a sub-agent of Claude Code in its parent\'s file', () => {
    const lines = rows([typed('Paint the shed'), typed('Look for the brush', { isSidechain: true }), { ...says('I am the sub-agent.'), isSidechain: true }, says('It is red.')])
    expect(words(read('claude', lines).said)).toEqual(['person: Paint the shed', 'agent: It is red.'])
  })
})

describe('when a line was written', () => {
  it('is its own time, and not one inside it', () => {
    const inside = '2020-01-01T00:00:00.000Z'
    expect(timeOf('claude', JSON.stringify({ message: { content: [{ type: 'tool_use', input: { timestamp: inside } }] }, timestamp: at(5) }))).toBe(NOW + 5_000)
    expect(timeOf('claude', JSON.stringify({ message: { timestamp: inside } }))).toBeNull()
    expect(timeOf('amp', JSON.stringify({ t: 'text', text: 'x', at: NOW }))).toBe(NOW)
    expect(timeOf('claude', JSON.stringify({ at: NOW }))).toBeNull()
    for (const count of [NOW / 1000, NOW, NOW * 1000]) expect(timeOf('grok', JSON.stringify({ timestamp: count }))).toBe(NOW)
    for (const line of ['null', '7', '{', '{"timestamp":"soon"}', '{"timestamp":1e300}']) expect(timeOf('claude', line)).toBeNull()
  })

  it('is, of every recorded line, what the rest of Harness takes it for', () => {
    let count = 0
    for (const [engine, name, lines] of samples) for (const line of lines) {
      const known = lineTime(line), row = JSON.parse(line) as Record<string, unknown> | null
      if (known === null || !(row?.timestamp ?? row?.recorded_at ?? row?.created_at)) continue
      count++
      expect(timeOf(engine, line), name).toBe(known)
    }
    expect(count).toBeGreaterThan(200)
  })
})

describe('what a line says besides', () => {
  it('is that a command ran, and no line for it', () => {
    const reader = new Lines('claude', () => NOW, 's')
    const told = made.claude['a day of it'].map((line) => { const said = reader.read(line, 0); return [said.map(({ from }) => from).join(), reader.hasCalled] })
    expect(told.slice(4, 9)).toEqual([['agent', false], ['', true], ['', true], ['agent', false], ['', false]])
  })

  it('is the question that waits, until it is answered', () => {
    const reader = new Lines('claude', () => NOW, 's'), [ask, answer] = rows([agent(use('q', 'AskUserQuestion', asks)), back('q', answered)])
    reader.read(ask, 0)
    expect(reader.standing).toMatchObject({ id: 'q', asked: { words: 'Which colour?', options: ['Red', 'Blue'] } })
    expect(words(reader.read(answer, 1))).toEqual(['person: Red'])
    expect(reader.standing).toBeUndefined()
  })

  it('is no question any more once its agent went on after the next prompt, as one shut at it and started again does', () => {
    const lines = rows([agent(use('q', 'AskUserQuestion', asks)), typed('Leave that. Sweep the floor.'), says('I sweep.'), agent(use('b')), back('b'), says('Swept.')])
    const reader = new Lines('claude', () => NOW, 's'), ids = lines.map((line, i) => { reader.read(line, i); return (reader.standing as { id: string } | undefined)?.id })
    expect(ids).toEqual(['q', 'q', undefined, 'b', undefined, undefined])
    expect(lines.map((_, i) => (whole('claude', lines.slice(0, i + 1)).standing as { id: string } | undefined)?.id)).toEqual(ids)
    expect(reader.since).toBeUndefined()
  })
  it('is where the oldest line that is still needed starts', () => {
    const reader = new Lines('claude', () => NOW, 's'), since: Array<number | undefined> = []
    rows([says('One.'), agent(use('a')), agent(use('b')), says('Two.'), back('a'), back('b')]).forEach((line, i) => { reader.read(line, i * 100); since.push(reader.since) })
    expect(since).toEqual([undefined, 100, 100, 100, 200, undefined])
  })

  it('is nothing, for a line that is no record', () => {
    const reader = new Lines('claude', () => NOW, 's')
    for (const line of ['null', '7', '"words"', '[]', '{', '{"type":"user","message":7}', '']) expect(reader.read(line, 0)).toEqual([])
    expect(words(reader.read(rows([says('Still here.')])[0], 0))).toEqual(['agent: Still here.'])
  })
})

describe('the lines kept for the calls still open', () => {
  const open = (i: number, long = 0): string => rows([agent(use(`o${i}`, 'AskUserQuestion', { ...asks, more: 'x'.repeat(long) }))])[0]
  const answer = (i: number): string => rows([back(`o${i}`, answered)])[0]

  it(`are ${OPEN_LINES} at most, the oldest let go`, () => {
    const reader = new Lines('claude', () => NOW, 's')
    for (let i = 0; i < OPEN_LINES + 3; i++) reader.read(open(i), i)
    expect(reader.since).toBe(3)
    expect(reader.read(answer(2), 0)).toEqual([])
    expect(words(reader.read(answer(3), 0))).toEqual(['person: Red'])
  })

  it('are 1 MB at most', () => {
    const reader = new Lines('claude', () => NOW, 's'), long = Math.floor(OPEN_BYTES / 3)
    for (let i = 0; i < 4; i++) reader.read(open(i, long), i)
    expect(reader.since).toBe(2)
    reader.read(open(9, OPEN_BYTES), 9)
    expect(reader.since).toBeUndefined()
  })
})

it('reads a cloud agent\'s words as its service writes them, with their time', () => {
  const lines = new Lines('cloud', () => NOW, 'cloud_a'), line = (from: string, text: unknown): string => JSON.stringify({ id: 'm1', from, text, at: '2026-12-30T09:00:00.000Z' })
  expect(lines.read(line('person', 'Paint the shed.'), 0)).toMatchObject([{ from: 'person', text: 'Paint the shed.' }])
  expect(lines.read(line('agent', 'It is blue now.'), 90)).toMatchObject([{ from: 'agent', text: 'It is blue now.' }])
  expect([lines.read(line('agent', 7), 180), lines.read('null', 270), lines.read('{"from":', 280)]).toEqual([[], [], []])
  expect(timeOf('cloud', line('agent', 'It is blue now.'))).toBe(Date.parse('2026-12-30T09:00:00.000Z'))
})
