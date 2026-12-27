import { describe, expect, it } from 'vitest'
import { askingOver } from '../../lib/questionController.js'
import { live } from './live.js'

const line = (timestamp: string | undefined, payload: object) => JSON.stringify({ ...(timestamp ? { timestamp } : {}), type: 'event_msg', payload })
const time = (iso: string) => Date.parse(iso)

describe('the Codex live parser', () => {
  // A Stop or Interrupt Codex ran before the next turn's opening record is about the turn before it (kit/stopHook.ts).
  it('a read says when its record was written, and a turn when it opened', () => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    expect(parser.ingest(line('2026-11-17T01:02:03.000Z', { type: 'user_message', message: 'go' })).at).toBe(time('2026-11-17T01:02:03.000Z'))
    expect(parser.snapshot().openedAt).toBe(time('2026-11-17T01:02:03.000Z'))
    expect(parser.ingest(line('2026-11-17T01:02:09.000Z', { type: 'agent_message', message: 'working' })).at).toBe(time('2026-11-17T01:02:09.000Z'))
    expect(parser.snapshot().openedAt).toBe(time('2026-11-17T01:02:03.000Z'))
  })

  it('a record with no timestamp says none, and the turn it opens has no opening time', () => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    parser.ingest(line('2026-11-17T01:02:03.000Z', { type: 'user_message', message: 'one' }))
    expect(parser.ingest(line(undefined, { type: 'user_message', message: 'two' })).at).toBeUndefined()
    expect(parser.snapshot().openedAt).toBeUndefined()
    expect(parser.ingest(line('soon', { type: 'agent_message', message: 'x' })).at).toBeUndefined()
    expect(parser.ingest('not json').at).toBeUndefined()
  })

  // Codex runs its Stop and waits for it before it writes the end, and an errored or prompt-hook-stopped
  // turn ends the same with no Stop: the core must never hold a Codex end for one (facts-codex §5).
  // #6170: a turn the account's limit refused keeps its card but is not failed: the row's limit says Needs you.
  it('a turn its limit refused ends with no failure, by its kind or by its words', () => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    for (const [at, error] of [
      ['2026-11-17T01:02:04.000Z', { message: 'Usage limit reached', codex_error_info: 'usage_limit_exceeded' }],
      ['2026-11-17T01:02:06.000Z', { message: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Aug 5th, 2026 11:09 AM." }],
    ] as const) {
      parser.ingest(line(at, { type: 'user_message', message: 'go' }))
      const refused = parser.ingest(line(at, { type: 'task_complete', turn_id: at, error }))
      expect(refused.failure).toBe(error.message)
      expect(refused.events.at(-1)).toEqual({ type: 'turn_ended', payload: {} })
    }
  })

  it('every turn end is marked over: finished, errored, aborted, or closed by the next prompt', () => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    const opened = parser.ingest(line('2026-11-17T01:02:03.000Z', { type: 'user_message', message: 'go' }))
    expect(opened.over).toBeUndefined()
    expect(parser.ingest(line('2026-11-17T01:02:04.000Z', { type: 'agent_message', message: 'done' })).over).toBeUndefined()
    const finished = parser.ingest(line('2026-11-17T01:02:05.000Z', { type: 'task_complete', turn_id: 't1', last_agent_message: null }))
    expect(finished.events.at(-1)).toEqual({ type: 'turn_ended', payload: {} })
    expect(finished.over).toBe(true)

    parser.ingest(line('2026-11-17T01:02:06.000Z', { type: 'user_message', message: 'fail' }))
    const errored = parser.ingest(line('2026-11-17T01:02:07.000Z', { type: 'task_complete', turn_id: 't2', error: { message: 'stream disconnected before completion' } }))
    expect(errored.events.at(-1)).toEqual({ type: 'turn_ended', payload: { error: true } })
    expect(errored.over).toBe(true)

    parser.ingest(line('2026-11-17T01:02:08.000Z', { type: 'user_message', message: 'stop me' }))
    const aborted = parser.ingest(line('2026-11-17T01:02:09.000Z', { type: 'turn_aborted', reason: 'interrupted' }))
    expect(aborted.events.at(-1)).toEqual({ type: 'turn_ended', payload: { aborted: true } })
    expect(aborted.over).toBe(true)

    parser.ingest(line('2026-11-17T01:02:10.000Z', { type: 'user_message', message: 'left open' }))
    const next = parser.ingest(line('2026-11-17T01:02:11.000Z', { type: 'user_message', message: 'next' }))
    expect(next.events.map((event) => event.type)).toEqual(['turn_ended', 'turn_started'])
    expect(next.over).toBe(true)
  })

  it.each(['replaced', 'review_ended', 'budget_limited'])('a turn Codex ended for %s is a plain end, marked over', (reason) => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    parser.ingest(line('2026-11-17T01:02:03.000Z', { type: 'user_message', message: 'go' }))
    const ended = parser.ingest(line('2026-11-17T01:02:04.000Z', { type: 'turn_aborted', reason }))
    expect(ended.events.at(-1)).toEqual({ type: 'turn_ended', payload: {} })
    expect(ended.over).toBe(true)
  })

  it('an end read with no turn open ends nothing and is not marked', () => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    const stray = parser.ingest(line('2026-11-17T01:02:03.000Z', { type: 'task_complete', turn_id: 't0', last_agent_message: null }))
    expect(stray.events).toEqual([])
    expect(stray.over).toBeUndefined()
  })
})

// An approval's id rests on it (lib/questionController.ts), so it has to read the same after a restart (#6147).
describe('which asking an approval of Codex is', () => {
  const START = '2026-12-24T01:00:00.000Z'
  const item = (payload: object) => JSON.stringify({ timestamp: START, type: 'response_item', payload })
  const go = (message = 'go', timestamp: string | undefined = START) => line(timestamp, { type: 'user_message', message })
  const call = (id: string, name = 'exec_command') => item({ type: 'function_call', call_id: id, name, arguments: '{"cmd":"npm test"}' })
  const script = (id: string, input: string) => item({ type: 'custom_tool_call', call_id: id, name: 'exec', input })
  const output = (id: string, type = 'function_call_output') => item({ type, call_id: id, output: 'ok' })
  const turnAfter = (...lines: string[]) => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    for (const text of lines) parser.ingest(text)
    return parser.snapshot()
  }
  const asking = (...lines: string[]) => turnAfter(...lines).asking

  it('is its turn and the last call settled in it, one Codex shows nobody too', () => {
    const before = asking(go(), call('a'), output('a'))
    expect(before).toEqual(expect.any(String))
    expect(asking(go(), call('a'), output('a'), call('b'))).toBe(before)
    const settled = asking(go(), call('a'), output('a'), call('b'), output('b'))
    const hidden = asking(go(), call('a'), output('a'), script('h', 'text(ALL_TOOLS.length)'), output('h', 'custom_tool_call_output'))
    expect(hidden).toEqual(expect.any(String))
    expect(new Set([before, settled, hidden, asking(go()), asking(go('go', '2026-12-24T02:00:00.000Z'))]).size).toBe(5)
  })

  it('says the one call open in it, and none before it, past it, or beside another', () => {
    const open = (...lines: string[]) => turnAfter(...lines).call
    expect(open(go(), call('a'))).toBe('a')
    expect(open(go(), call('a'), output('a'), call('b'))).toBe('b')
    for (const lines of [[go()], [go(), call('a'), output('a')], [go(), call('a'), call('b')], [go(), call('a'), go('next')], [call('a')]]) expect(open(...lines)).toBeUndefined()
    const [asked, beside] = [turnAfter(go(), call('a'), output('a'), call('b')), turnAfter(go(), call('a'), output('a'), call('b'), call('c'), output('c'))]
    const over = (...lines: string[]) => askingOver(asked.asking!, asked.call, turnAfter(...lines).asking!)
    expect(askingOver(asked.asking!, asked.call, beside.asking!)).toBe(false)
    expect(over(go(), call('a'), output('a'), call('b'))).toBe(false)
    expect(over(go(), call('a'), output('a'), call('b'), output('b'))).toBe(true)
    expect(over(go('next', '2026-12-24T02:00:00.000Z'))).toBe(true)
    expect(askingOver(asked.asking!, undefined, beside.asking!)).toBe(false)
  })

  it('is not told before a turn opens, with no opening time, past a cut record or a call with no id, nor while two calls are open', () => {
    expect(asking()).toBeUndefined()
    expect(asking(call('a'), output('a'))).toBeUndefined()
    expect(asking(line(undefined, { type: 'user_message', message: 'go' }))).toBeUndefined()
    expect(asking(go(), '{"type":"respo')).toBeUndefined()
    expect(asking(go(), output(''))).toBeUndefined()
    expect(asking(go(), call(''))).toBeUndefined()
    expect(asking(go(), call('a'), call('b'))).toBeUndefined()
    expect(asking(go(), '', call('a'))).toBe(asking(go()))
  })

  it('is not told while a script runs that can ask more than once; one that is a single call asks once', () => {
    const once = 'text(await tools.exec_command({cmd: "npm test"}))'
    expect(asking(go(), script('s', once))).toBe(asking(go()))
    const loop = 'for (const n of [1, 2]) await tools.exec_command({cmd: "npm test"})'
    expect(asking(go(), script('s', loop))).toBeUndefined()
    expect(asking(go(), script('s', loop), output('s', 'custom_tool_call_output'))).toEqual(expect.any(String))
  })

  it.each(['spawn_agent', 'send_message', 'wait_agent'])('is not told once a child is at work (%s), in later turns too: one outlives its turn', (tool) => {
    expect(asking(go(), call('s', tool))).toBeUndefined()
    expect(asking(go(), call('s', tool), output('s'), line(START, { type: 'task_complete', turn_id: 't' }), go('next'))).toBeUndefined()
  })
})

// What an approval's card is read beside (kit/questionPane.ts `besideRecord`, #6258).
describe('the commands open in a turn of Codex', () => {
  const at = '2026-12-24T01:00:00.000Z'
  const item = (payload: object) => JSON.stringify({ timestamp: at, type: 'response_item', payload })
  const begun = line(at, { type: 'task_started' })
  const go = `${begun}\n${line(at, { type: 'user_message', message: 'go' })}`
  const call = (id: string, cmd: unknown, name = 'exec_command') => item({ type: 'function_call', call_id: id, name, arguments: JSON.stringify({ cmd }) })
  const script = (id: string, input: string) => item({ type: 'custom_tool_call', call_id: id, name: 'exec', input })
  const output = (id: string, type = 'function_call_output') => item({ type, call_id: id, output: 'ok' })
  const commands = (...lines: string[]) => {
    const parser = live.create({ engine: 'codex', codexHome: undefined })
    for (const text of lines.join('\n').split('\n')) parser.ingest(text)
    return parser.snapshot().commands
  }

  it('are those not settled yet, beside a subagent too', () => {
    expect(commands(go)).toEqual([])
    expect(commands(go, call('a', 'npm test'))).toEqual(['npm test'])
    expect(commands(go, call('a', 'npm test'), call('b', 'ls'))).toEqual(['npm test', 'ls'])
    expect(commands(go, call('a', 'npm test'), call('b', 'ls'), output('a'))).toEqual(['ls'])
    expect(commands(go, call('s', undefined, 'spawn_agent'), output('s'), call('w', undefined, 'wait_agent'), call('a', 'ls'))).toEqual(['ls'])
    // Words sent while a call waits end no call of it; a turn that ended has none.
    const next = line(at, { type: 'user_message', message: 'next' })
    expect(commands(go, call('a', 'npm test'), next)).toEqual(['npm test'])
    expect(commands(go, call('a', 'npm test'), line(at, { type: 'turn_aborted', reason: 'interrupted' }), begun, next)).toEqual([])
  })

  it('are a script\'s own, where every call of it is written out', () => {
    expect(commands(go, script('x', 'text(await tools.exec_command({cmd:"touch a"}));'))).toEqual(['touch a'])
    expect(commands(go, script('x', 'text(await tools.exec_command({cmd:"touch a"}));\ntext(await tools.exec_command({cmd:"touch b"}));'))).toEqual(['touch a', 'touch b'])
    expect(commands(go, script('x', 'text(await tools.exec_command({cmd:"touch a"}));'), item({ type: 'custom_tool_call_output', call_id: 'x', output: 'Script completed' }))).toEqual([])
    expect(commands(go, script('x', 'for (const f of files) await tools.exec_command({cmd: f})'))).toBeNull()
    // Whatever stands round its calls; one made of an earlier output is not known.
    expect(commands(go, script('x', 'const name = "a";\nconst [one, two] = await Promise.all([tools.exec_command({cmd:"touch " + name}), tools.exec_command({cmd:"ls"})]);\ntext(one.output); text(two.output);'))).toEqual(['touch a', 'ls'])
    expect(commands(go, script('x', 'const one = await tools.exec_command({cmd:"ls"});\ntext(await tools.exec_command({cmd:"touch " + one.output}));'))).toBeNull()
    // The same one many times is one.
    expect(commands(go, script('x', 'text(await tools.exec_command({cmd:"touch a"}));\n'.repeat(12)))).toEqual(['touch a'])
  })

  // Its output is written at once where it goes on: its later commands ask then, in the turn or after it.
  it('are a script\'s until it is over, though it was answered as running', () => {
    const running = (id: string, type?: string) => item({ type: type ?? 'custom_tool_call_output', call_id: id,
      output: [{ type: 'input_text', text: 'Script running with cell ID 7\nWall time 1s\nOutput:\n' }] })
    const wait = (id: string, cell = '7') => item({ type: 'function_call', call_id: id, name: 'wait', arguments: JSON.stringify({ cell_id: cell }) })
    const start = [go, script('x', 'text(await tools.exec_command({cmd:"touch a"}));'), running('x')]
    expect(commands(...start)).toEqual(['touch a'])
    expect(commands(...start, wait('w'))).toEqual(['touch a'])
    expect(commands(...start, wait('w'), running('w', 'function_call_output'))).toEqual(['touch a'])
    expect(commands(...start, wait('w', '8'), item({ type: 'function_call_output', call_id: 'w', output: 'Script completed' }))).toEqual(['touch a'])
    expect(commands(...start, line(at, { type: 'task_complete' }), go)).toEqual(['touch a'])
    const said = (id: string, text: string, type = 'function_call_output') => item({ type, call_id: id, output: [{ type: 'input_text', text }] })
    const over = said('w', 'Script completed\nWall time 7.0 seconds\nOutput:\n')
    expect(commands(...start, wait('w'), over)).toEqual([])
    // Not by a wait that failed, one of another tool's, or what the script says as it goes.
    expect(commands(...start, wait('w'), said('w', 'failed to parse function arguments: invalid type'))).toEqual(['touch a'])
    const other = item({ type: 'function_call', call_id: 'w', name: 'wait', namespace: 'mcp__x', arguments: '{"cell_id":"7"}' })
    expect(commands(...start, other, over)).toEqual(['touch a'])
    expect(commands(go, script('x', 'text(await tools.exec_command({cmd:"touch a"}));'), said('x', 'hi there', 'custom_tool_call_output'), said('x', 'more', 'custom_tool_call_output'))).toEqual(['touch a'])
    // More than are said, then over again; another tool of the name is no script.
    const many = [...Array(9).keys()].map((n) => String(n + 20))
    const cells = many.flatMap((n) => [script(`s${n}`, `text(await tools.exec_command({cmd:"touch ${n}"}));`), said(`s${n}`, `Script running with cell ID ${n}`, 'custom_tool_call_output')])
    expect(commands(go, ...cells)).toBeNull()
    expect(commands(go, ...cells, ...many.flatMap((n) => [wait(`w${n}`, n), said(`w${n}`, 'Script completed')]))).toEqual([])
    const docker = item({ type: 'function_call', call_id: 'd', name: 'exec', namespace: 'mcp__docker', arguments: '{}' })
    expect(commands(go, docker, output('d'), call('b', 'ls'))).toEqual(['ls'])
    // A cell whose script isn't known: what it runs isn't either.
    expect(commands(go, wait('w', '9'), running('w', 'function_call_output'))).toBeNull()
    expect(commands(go, script('x', 'text(await tools.exec_command({cmd:"touch a"}));'), said('x', 'Script completed', 'custom_tool_call_output'), running('x'))).toBeNull()
    // An interrupt ends it. A second under its id leaves both unknown.
    expect(commands(...start, line(at, { type: 'turn_aborted', reason: 'interrupted' }), go)).toEqual([])
    expect(commands(...start, line(at, { type: 'turn_aborted', reason: 'replaced' }), go)).toEqual(['touch a'])
    expect(commands(...start, script('y', 'text(await tools.exec_command({cmd:"touch b"}));'), running('y'))).toBeNull()
    expect(commands(go, script('x', 'for (const f of files) await tools.exec_command({cmd: f})'), running('x'), call('b', 'ls'))).toBeNull()
  })

  it('are not told where a call runs one in a way not known', () => {
    for (const name of ['shell', 'shell_command', 'container.exec', 'unified_exec', 'functions.exec_command']) {
      expect(commands(go, call('a', 'ls', name), call('b', 'npm test')), name).toBeNull()
    }
    expect(commands(go, script('x', 'await tools.shell_command({command:"ls"});\nawait tools.exec_command({cmd:"npm test"});'))).toBeNull()
    expect(commands(go, item({ type: 'local_shell_call', call_id: 'l', action: { command: ['ls'] } }))).toBeNull()
    expect(commands(go, item({ type: 'function_call', call_id: 'a', name: 'exec_command', arguments: JSON.stringify({ cmd: 'ls', shell: '/tmp/x' }) }))).toBeNull()
    expect(commands(go, call('a', 'ls'), call('a', 'npm test'))).toBeNull()
  })

  it('are not told before a turn opens, past a cut record or a call with no id, or when too long to send', () => {
    expect(commands()).toBeNull()
    expect(commands(call('a', 'ls'))).toBeNull()
    // Calls made before a turn's first words, as where it began on a picture alone, are its own.
    expect(commands(begun, call('a', 'ls'), line(at, { type: 'user_message', message: 'and this' }), call('b', 'npm test'))).toEqual(['ls', 'npm test'])
    // A turn read from words sent in its middle, its start not found: the calls before them aren't known.
    expect(commands(line(at, { type: 'user_message', message: 'and this' }), call('a', 'ls'))).toBeNull()
    expect(commands(go, call('a', 'ls'), '{"timestamp":"2026-12-24T01:00')).toBeNull()
    expect(commands(go, call('', 'ls'))).toBeNull()
    expect(commands(go, call('a', ['ls']))).toBeNull()
    expect(commands(go, call('a', 'x'.repeat(8193)))).toBeNull()
  })
})
