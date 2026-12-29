import { describe, expect, it } from 'vitest'
import { messagesToEvents } from '../../engines/claude/normalize.js'
import { CodexNormalizer } from '../../engines/codex/normalizer.js'
import { keptText, MESSAGE_MAX, questionIn, saidIn } from './history.js'

const NOW = Date.parse('2026-12-29T09:00:00Z')
const line = (role: 'user' | 'assistant', content: unknown): string => JSON.stringify({ type: role, message: { role, content, ...(role === 'assistant' ? { stop_reason: 'tool_use' } : {}) } })
const call = (id: string, name: string, input: unknown): string => line('assistant', [{ type: 'tool_use', id, name, input }])
const result = (id: string, content: string, isError = false): string => line('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }])
const said = (...lines: string[]): string[] => saidIn(messagesToEvents(lines), NOW).said.map(({ from, text }) => `${from}: ${text}`)
/** The same of a Codex rollout's records, as its own reader replays them. */
const rollout = (...payloads: Array<Record<string, unknown>>): ReturnType<typeof saidIn> => {
  const reader = new CodexNormalizer('replay')
  return saidIn(payloads.flatMap((payload) => reader.ingest(JSON.stringify({ type: 'call_id' in payload ? 'response_item' : 'event_msg', payload }))), NOW)
}

describe('a conversation as it is kept', () => {
  it('is what was said and one line a call, never a result, a thought or a picture', () => {
    expect(said(
      line('user', [{ type: 'text', text: 'fix the login' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }]),
      line('assistant', [{ type: 'thinking', thinking: 'they want the login fixed' }, { type: 'text', text: 'Let me look.' }]),
      call('t1', 'Bash', { command: 'grep -rn login src\necho done', description: 'Find the login' }),
      result('t1', 'src/login.ts:12: secret output'),
      call('t2', 'Edit', { file_path: '/work/src/login.ts', old_string: 'a', new_string: 'b' }),
      result('t2', 'ok'),
      line('assistant', [{ type: 'text', text: 'Fixed.' }]),
    )).toEqual(['person: fix the login [a picture]', 'agent: Let me look.', 'tool: Bash grep -rn login src Find the login', 'tool: Edit /work/src/login.ts', 'agent: Fixed.'])
    const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
    expect(said(line('user', [picture]))).toEqual(['person: [a picture]'])
    expect(said(line('user', [{ type: 'text', text: 'make it like [Image #1]' }, picture]))).toEqual(['person: make it like [Image #1]'])
  })

  it('has what Claude Code tells between two calls, which stands among its thoughts, and no thought', () => {
    const lines = [
      line('user', 'fix the login'),
      line('assistant', [{ type: 'thinking', thinking: '', signature: 'x' }]),
      line('assistant', [{ type: 'thinking', thinking: 'The login works again. Now the tests.', signature: 'x' }]),
      call('t1', 'Bash', { command: 'npm test' }),
      result('t1', 'ok'),
      line('assistant', [{ type: 'thinking', thinking: `Okay, they want the login fixed. ${'Let me think about it. '.repeat(40)}` }]),
      line('assistant', [{ type: 'text', text: 'Fixed.' }]),
    ]
    const all = saidIn(messagesToEvents(lines), NOW, true).said
    expect(all.map(({ from, text }) => `${from}: ${text}`)).toEqual(['person: fix the login', 'agent: The login works again. Now the tests.', 'tool: Bash npm test', 'agent: Fixed.'])
    expect(all.map(({ update }) => update === true)).toEqual([false, true, false, false])
    // Another engine's thoughts have their words, and are none of these.
    expect(said(...lines)).toEqual(['person: fix the login', 'tool: Bash npm test', 'agent: Fixed.'])
  })

  it('has no key in it, a call\'s before it is cut', () => {
    const key = ['gh', 'p_', 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY', 'abcd'].join('')
    const lines = said(line('user', `use ${key}`), call('t1', 'Bash', { command: `${'x'.repeat(280)} TOKEN=${key}` }))
    expect(lines[0]).toBe('person: use [secret]')
    expect(lines.join('')).not.toContain('aB3d')
  })

  it('keeps a long message\'s start and end', () => {
    const text = `BEGIN ${'a word '.repeat(4_000)}END`, kept = keptText(text)!
    expect(kept.cut).toBe(true)
    expect(kept.text.length).toBeLessThanOrEqual(MESSAGE_MAX + 3)
    expect(kept.text.startsWith('BEGIN a word')).toBe(true)
    expect(kept.text.endsWith('END')).toBe(true)
    const longer = keptText(`BEGIN ${'😀 '.repeat(50_000)}password=hunter2 END`)!
    expect(longer.text.endsWith('password=[secret] END')).toBe(true)
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(longer.text)).toBe(false)
    expect(keptText('x'.repeat(MESSAGE_MAX))!.cut).toBeUndefined()
    expect(keptText(' \n ')).toBeNull()
  })

  it('takes a limit reached, and an engine\'s own error, for a notice', () => {
    expect(said(line('assistant', [{ type: 'text', text: "You've hit your session limit · resets 3pm (Asia/Ho_Chi_Minh)" }]), line('assistant', [{ type: 'text', text: 'API Error: 529 Overloaded' }]),
      line('assistant', [{ type: 'text', text: 'The API error is fixed.' }])).map((one) => one.split(':')[0])).toEqual(['harness', 'harness', 'agent'])
  })
})

describe('a question it asks', () => {
  const ask = { questions: [{ question: 'Which database?', header: 'DB', multiSelect: false, options: [{ label: 'Postgres', description: 'What we run' }, { label: 'SQLite', description: '' }] }] }

  it('is its own words with each choice on a line, and stands until it is answered', () => {
    const { said: messages, standing } = saidIn(messagesToEvents([line('user', 'pick'), call('t1', 'AskUserQuestion', ask)]), NOW)
    expect(messages.at(-1)).toEqual({ from: 'agent', text: 'Which database?\n- Postgres: What we run\n- SQLite' })
    expect(standing).toMatchObject({ id: 't1', asked: { words: 'Which database?', options: ['Postgres', 'SQLite'] } })
  })

  it.each([
    ['a choice', 'User has answered your questions: "Which database?"="Postgres". You can now continue with the user\'s answers in mind.', 'Postgres'],
    ['two answers', 'User has answered your questions: "Which database?"="Postgres", "Where?"="In the EU, for now". You can now continue.', 'Postgres\nIn the EU, for now'],
    ['Codex\'s form', '{"answers":{"db":{"answers":["Postgres"]}}}', 'Postgres'],
  ])('is answered by the person: %s', (_name, output, answer) => {
    const { said: messages, standing } = saidIn(messagesToEvents([call('t1', 'AskUserQuestion', ask), result('t1', output)]), NOW)
    expect(messages.at(-1)).toMatchObject({ from: 'person', text: answer, answers: true })
    expect(standing).toBeUndefined()
  })

  it('is answered by nobody when they closed it', () => {
    expect(said(call('t1', 'AskUserQuestion', ask), result('t1', 'User declined to answer questions', true))).toHaveLength(1)
  })

  it('is Codex\'s own, which hands its form over as text, and one that does not stop the turn', () => {
    const form = { questions: [{ id: 'db', header: 'DB', question: 'Which database?', options: [{ label: 'Postgres', description: 'What we run' }, { label: 'SQLite', description: '' }] }] }
    const { said: messages, standing } = rollout({ type: 'function_call', call_id: 'c1', name: 'request_user_input', arguments: JSON.stringify(form) })
    expect(messages).toEqual([{ from: 'agent', text: 'Which database?\n- Postgres: What we run\n- SQLite' }])
    expect(standing).toMatchObject({ id: 'c1', asked: { words: 'Which database?', options: ['Postgres', 'SQLite'] } })
    const queued = rollout(
      { type: 'function_call', call_id: 'c2', name: 'request_user_input_async', arguments: JSON.stringify({ questions: [{ title: 'Merge now or after the review?', options: ['Merge now', 'After the review'] }] }) },
      { type: 'function_call_output', call_id: 'c2', output: '{"accepted":true}' },
      { type: 'user_message', message: '<send_user_message_question_reply>[{"answer":"Merge now","question":"Merge now or after the review?","questionItemId":"q1"}]</send_user_message_question_reply>' })
    expect(queued.said.map(({ from, text }) => `${from}: ${text}`)).toEqual(['agent: Merge now or after the review?\n- Merge now\n- After the review', 'person: Merge now or after the review? → Merge now'])
    expect(queued.standing).toBeUndefined()
  })

  it('has no one list of choices when it is several', () => {
    expect(questionIn({ questions: [{ q: 'A?', options: ['1', '2'] }, { q: 'B?', options: ['3'] }] })).toEqual({ words: 'A?\nB?', options: [], text: 'A?\n- 1\n- 2\n\nB?\n- 3' })
    expect(questionIn({ questions: [] })).toBeNull()
  })
})

describe('a plan it wants approved', () => {
  const plan = '# Move the login\n\n1. New table\n2. Copy the rows'

  it('is the plan itself, and stands until the person says yes', () => {
    const { said: messages, standing } = saidIn(messagesToEvents([call('t1', 'ExitPlanMode', { plan, planFilePath: '/p.md' })]), NOW)
    expect(messages).toEqual([{ from: 'agent', text: `Approve this plan?\n\n${plan}` }])
    expect(standing).toMatchObject({ id: 't1', asked: { words: 'Approve this plan?', options: [] } })
    expect(said(call('t1', 'ExitPlanMode', { plan }), result('t1', 'User has approved your plan. You can now start coding. Start with updating your todo list if applicable'))).toEqual([`agent: Approve this plan?\n\n${plan}`, 'person: [approved the plan]'])
    expect(said(call('t1', 'ExitPlanMode', { plan }), result('t1', `${REFUSED} To tell you how to proceed, the user said:\nkeep the old table`, true)).at(-1)).toBe('person: keep the old table')
  })

  it('is told as cut when its computer gives its start alone, and as a call when it gives none of it', () => {
    expect(saidIn(messagesToEvents([call('t1', 'ExitPlanMode', { plan: 'step '.repeat(1_000) })]), NOW).said[0]).toMatchObject({ from: 'agent', cut: true, text: expect.stringMatching(/\n…$/) })
    expect(said(call('t1', 'ExitPlanMode', {}))).toEqual(['tool: ExitPlanMode'])
  })
})

// As Claude Code 2.1.358 words them.
const REFUSED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file)."
const STOPPED = "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed."

it('has what the person did to a call: refused it, with words or without, or stopped it', () => {
  const push = call('t1', 'Bash', { command: 'git push' })
  expect(said(push, result('t1', `${REFUSED} To tell you how to proceed, the user said:\nnot on a Friday`, true))).toEqual(['tool: Bash git push', 'person: not on a Friday'])
  expect(said(push, result('t1', `${REFUSED} STOP what you are doing and wait for the user to tell you how to proceed.`, true))).toEqual(['tool: Bash git push', 'person: [refused this]'])
  expect(said(push, result('t1', STOPPED, true))).toEqual(['tool: Bash git push', 'person: [stopped it]'])
  expect(said(push, result('t1', `grep: ${REFUSED}`, true))).toEqual(['tool: Bash git push'])
})

it('has what was said until the person stopped it, and that they did', () => {
  expect(said(line('user', 'fix it'), line('assistant', [{ type: 'text', text: 'I will first' }]), line('user', [{ type: 'text', text: '[Request interrupted by user]' }]), line('user', 'no, the other one')))
    .toEqual(['person: fix it', 'agent: I will first', 'harness: [Request interrupted by user]', 'person: no, the other one'])
})

it('stands at the call that has no result', () => {
  expect(saidIn(messagesToEvents([call('t1', 'Read', { file_path: 'a' }), result('t1', 'x'), call('t2', 'Bash', { command: 'git push' })]), NOW).standing).toEqual({ id: 't2', call: 'Bash git push' })
})
