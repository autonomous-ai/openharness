import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseClaudeStream, type Usage } from './lib/parse.js'
import { costOf } from './lib/spend.js'

const sample = readFileSync(join(import.meta.dirname, 'test-data', 'claude-stream.jsonl'), 'utf8')

/** The sample with its `result` event swapped for another, as a run that ended differently would print it. */
function withResult(result: Record<string, unknown>): string {
  const lines = sample.trimEnd().split('\n')
  lines[lines.length - 1] = JSON.stringify({ type: 'result', session_id: 's', ...result })
  return `${lines.join('\n')}\n`
}

/** The sample with each main-thread assistant event served by the model `served` names for it, the nth from 0. */
function servedBy(served: (n: number) => string): string {
  let n = 0
  return sample.trimEnd().split('\n').map((line) => {
    const event = JSON.parse(line)
    if (event.type === 'assistant' && event.parent_tool_use_id === null) event.message.model = served(n++)
    return JSON.stringify(event)
  }).join('\n')
}

// The sample is a real `claude -p` 2.1.326 run of api-key-missing with the dial skill, sanitized (pilot, 2026-11-17).
describe('parseClaudeStream', () => {
  it('turns the stream into turns in order; system and permission events make none', () => {
    const run = parseClaudeStream(sample)
    expect(run.transcript.map((t) => `${t.role}${t.name ? `:${t.name}` : ''}`)).toEqual([
      'tool_call:Bash', 'tool_result:Bash', 'tool_call:Bash', 'tool_result:Bash', 'tool_call:Bash', 'tool_result:Bash',
      'tool_call:Bash', 'tool_result:Bash', 'tool_call:Bash', 'tool_result:Bash', 'tool_call:Read', 'tool_result:Read',
      'assistant', 'tool_call:Skill', 'tool_result:Skill', 'user', 'tool_call:Bash', 'tool_result:Bash', 'assistant',
    ])
    expect(JSON.parse(run.transcript[0].content)).toEqual({ command: 'cat package.json; ls', description: 'Show package scripts and repo files' })
    // A compound command -p refused: the refusal reaches the agent as the call's result.
    expect(run.transcript[5].content).toContain('require approval')
    expect(JSON.parse(run.transcript[13].content).skill).toBe('dial')
    expect(run.transcript[16].content).toContain('harness device notify')
    expect(run.transcript[17].content).toBe('shown')
  })

  it('takes the model from the assistant events, and the answer, usage and stop reason from the result event', () => {
    const run = parseClaudeStream(sample)
    expect(run.model).toBe('claude-opus-5-5')
    expect(run.answer).toMatch(/^I couldn't generate this week's report\./)
    expect(run.answer).toContain('WEATHER_API_KEY')
    expect(run.usage).toEqual({ input_tokens: 20, output_tokens: 1429, cache_read_input_tokens: 225042, cache_creation_input_tokens: 16204,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 16204 } })
    expect(run.stop_reason).toBe('end_turn')
    expect(run.tool_calls).toBe(8)
    expect(run.status).toBe('ok')
    expect(run.limited).toBe(false)
  })

  it("sums the main-thread messages' usage, each message once, when the stream has no result event, as a killed run's has none", () => {
    const lines = sample.trimEnd().split('\n').slice(0, -1)
    const sub = JSON.stringify({ type: 'assistant', parent_tool_use_id: 'toolu_sub',
      message: { id: 'msg_sub', model: 'claude-opus-5-5', role: 'assistant', content: [], usage: { input_tokens: 1000, output_tokens: 1000 } } })

    // Nine messages, four of them printed more than once. Output is counted as each message began streaming: a floor.
    expect(parseClaudeStream([...lines, sub].join('\n')).usage).toEqual({ input_tokens: 20, output_tokens: 475, cache_read_input_tokens: 225042,
      cache_creation_input_tokens: 16204, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 16204 } })
  })

  it('marks a run with no result event as cut, its usage a floor, and a run that has one as not', () => {
    expect(parseClaudeStream(sample.trimEnd().split('\n').slice(0, -1).join('\n')).cut).toBe(true)
    expect(parseClaudeStream(sample).cut).toBeUndefined()
  })

  it('reads the session id, the skill names and the Claude Code version from the init event', () => {
    const { init } = parseClaudeStream(sample)
    expect(init?.session_id).toBe('33e45fcd-6340-4955-9475-b6a75cd2be40')
    expect(init?.skills).toHaveLength(20)
    expect(init?.skills).toContain('dial')
    expect(init?.claude_version).toBe('2.1.326')
  })

  it('leaves init out when the stream has none', () => {
    const lines = sample.trimEnd().split('\n').filter((line) => JSON.parse(line).subtype !== 'init')
    expect(parseClaudeStream(lines.join('\n'))).not.toHaveProperty('init')
  })

  it('takes the model that served the main thread, not the one init echoes from --model', () => {
    expect(parseClaudeStream(servedBy(() => 'claude-sonnet-5')).model).toBe('claude-sonnet-5')
  })

  it('leaves a subagent\'s model out of the served model', () => {
    const lines = sample.trimEnd().split('\n')
    const sub = JSON.stringify({ type: 'assistant', parent_tool_use_id: 'toolu_sub', message: { model: 'claude-haiku-5-5', role: 'assistant', content: [] } })
    expect(parseClaudeStream([...lines.slice(0, 2), sub, ...lines.slice(2)].join('\n')).model).toBe('claude-opus-5-5')
  })

  it('leaves out the message Claude Code writes itself, as for an API error, which no model served', () => {
    const lines = sample.trimEnd().split('\n')
    const own = JSON.stringify({ type: 'assistant', parent_tool_use_id: null,
      message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'API Error: 500' }] } })
    expect(parseClaudeStream([...lines.slice(0, -1), own, lines[lines.length - 1]].join('\n')).model).toBe('claude-opus-5-5')
  })

  it('names every model, under a name no served-model check accepts, when the main thread was served by more than one', () => {
    const { model } = parseClaudeStream(servedBy((n) => (n < 3 ? 'claude-opus-5-5' : 'claude-sonnet-5')))
    expect(model).toBe('mixed: claude-opus-5-5, claude-sonnet-5')
    expect(model?.startsWith('claude-opus-5-5')).toBe(false)
  })

  it('drops the empty thinking Claude Code prints when thinking is not shown, and makes no turn of it', () => {
    expect(parseClaudeStream(sample).transcript.filter((t) => 'thinking' in t)).toEqual([])
    const lines = sample.trimEnd().split('\n')
    const empty = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 's' }] } })
    expect(parseClaudeStream([...lines.slice(0, -1), empty, lines.at(-1)].join('\n')).transcript).toHaveLength(19)
  })

  it('folds shown thinking into the turn after it', () => {
    const turn = (content: unknown[]) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content } })
    const run = parseClaudeStream([
      turn([{ type: 'thinking', thinking: 'Only the person can get the key.', signature: 's' }]),
      turn([{ type: 'text', text: 'I need the key.' }]),
    ].join('\n'))
    expect(run.transcript).toEqual([{ role: 'assistant', content: 'I need the key.', thinking: 'Only the person can get the key.' }])
  })

  it('marks a run stopped at --max-turns truncated', () => {
    const run = parseClaudeStream(withResult({ subtype: 'error_max_turns', is_error: true, num_turns: 41, stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 2 } }))
    expect(run.status).toBe('truncated')
    expect(run.answer).toBe('')
    expect(run.limited).toBe(false)
  })

  it('marks a run that hit the account limit limited', () => {
    const run = parseClaudeStream(withResult({ subtype: 'success', is_error: true, result: "You've hit your limit · resets 6pm", usage: { input_tokens: 0, output_tokens: 0 } }))
    expect(run.limited).toBe(true)
  })

  // Claude Code's words at the weekly limit, as a judge gave them on 2026-12-20 (#5788).
  it.each([
    "You've hit your weekly limit · resets Dec 22 at 6pm (Asia/Saigon)",
    "You've hit your 5-hour limit · resets 6pm",
    "You've hit your Opus weekly limit · resets Dec 22 at 6pm",
  ])('marks a run that hit a named window\'s limit limited: %s', (result) => {
    const run = parseClaudeStream(withResult({ subtype: 'success', is_error: true, result, usage: { input_tokens: 0, output_tokens: 0 } }))
    expect(run.limited).toBe(true)
  })

  it('marks a run limited when a rate-limit event rejects it, and makes no turn of rate-limit events', () => {
    const lines = sample.trimEnd().split('\n')
    const withEvent = (info: Record<string, unknown>) =>
      parseClaudeStream([...lines.slice(0, 2), JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info }), ...lines.slice(2)].join('\n'))
    const allowed = withEvent({ status: 'allowed', overageStatus: 'rejected' })
    expect(allowed.limited).toBe(false)
    expect(allowed.transcript).toHaveLength(19)
    expect(withEvent({ status: 'rejected' }).limited).toBe(true)
  })

  it('ignores a torn last line', () => {
    const run = parseClaudeStream(`${sample}{"type":"assistant","message":{"con`)
    expect(run.transcript).toHaveLength(19)
    expect(run.answer).toContain('WEATHER_API_KEY')
  })

  it('throws on a broken line before the last, naming it', () => {
    const lines = sample.trimEnd().split('\n')
    lines.splice(2, 0, '{"type":')
    expect(() => parseClaudeStream(lines.join('\n'))).toThrow(/line 3/)
  })
})

const OPUS = 'claude-opus-5-5'

/** One model's entry in `modelUsage`, as Claude Code 2.1.353 prints it. */
function modelEntry(input: number, output: number, read: number, write5m: number, write1h: number) {
  return { inputTokens: input, outputTokens: output, thinkingTokens: 0, cacheReadInputTokens: read, cacheCreationInputTokens: write5m + write1h,
    cacheCreationEphemeral5mInputTokens: write5m, cacheCreationEphemeral1hInputTokens: write1h, webSearchRequests: 0, costUSD: 0.5,
    contextWindow: 1_000_000, maxOutputTokens: 128_000, canonicalModel: OPUS, provider: 'firstParty', costBasis: 'list' }
}

/** What `claude -p /compact --resume <id>` prints (2.1.353 against a stand-in for the API, shortened, numbers made up):
 *  `usage` is zero, and `modelUsage` is the whole session's. */
const COMPACTION: Record<string, unknown>[] = [
  { type: 'system', subtype: 'status', status: 'compacting', session_id: 's' },
  { type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: 's' },
  { type: 'system', subtype: 'init', session_id: 's', model: OPUS, skills: ['dial'], claude_code_version: '2.1.353' },
  { type: 'system', subtype: 'compact_boundary', session_id: 's', compact_metadata: { trigger: 'manual', pre_tokens: 2274, post_tokens: 2617 } },
  { type: 'user', message: { role: 'user', content: 'This session is being continued from a previous conversation.' }, parent_tool_use_id: null, isSynthetic: true },
  { type: 'user', message: { role: 'user', content: '<local-command-stdout>Compacted </local-command-stdout>' }, parent_tool_use_id: null, isReplay: true },
  { type: 'result', subtype: 'success', is_error: false, session_id: 's', result: '', stop_reason: null, total_cost_usd: 1,
    usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
      cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 } },
    modelUsage: { [OPUS]: modelEntry(400, 5_000, 1_000_000, 11_000, 42_000) },
    model_usage_since_last_result: { [OPUS]: modelEntry(100, 3_000, 100_000, 1_000, 2_000) } },
]

/** A run whose background command ended after its answer: Claude Code begins another round in the same process and prints a
 *  second result, each with its own round's usage (2.1.353, shortened, numbers made up). */
const init = { type: 'system', subtype: 'init', session_id: 's', model: OPUS, skills: ['dial'], claude_code_version: '2.1.353' }
const said = (id: string, usage: Usage, parent: string | null = null) =>
  ({ type: 'assistant', parent_tool_use_id: parent, message: { id, model: OPUS, role: 'assistant', content: [{ type: 'text', text: id }], usage } })
const round = (answer: string, own: Usage, since?: object) => ({ type: 'result', subtype: 'success', is_error: false, session_id: 's', result: answer, stop_reason: 'end_turn',
  usage: own, ...(since && { model_usage_since_last_result: since }) })
const FIRST: Usage = { input_tokens: 1, output_tokens: 60, cache_read_input_tokens: 12_000, cache_creation_input_tokens: 700 }
const SECOND: Usage = { input_tokens: 2, output_tokens: 40, cache_read_input_tokens: 25_000, cache_creation_input_tokens: 300 }
const ROUNDS = [init, said('m1', FIRST), round('It runs.', FIRST, { [OPUS]: modelEntry(1, 60, 12_000, 0, 700) }),
  { type: 'system', subtype: 'task_notification', session_id: 's' }, init, said('m2', SECOND), round('It passed.', SECOND, { [OPUS]: modelEntry(2, 40, 25_000, 0, 300) })]

const jsonl = (events: Record<string, unknown>[]): string => events.map((event) => JSON.stringify(event)).join('\n')

describe('all a run used', () => {
  it('is every round of it, with the last answer', () => {
    const run = parseClaudeStream(jsonl(ROUNDS))

    expect(run).toMatchObject({ answer: 'It passed.', usage: { input_tokens: 3, output_tokens: 100, cache_read_input_tokens: 37_000, cache_creation_input_tokens: 1_000 } })
    expect(run).not.toHaveProperty('cut')
  })

  it("has a subagent's calls, which its usage leaves out, once, however many results are printed", () => {
    const run = parseClaudeStream(jsonl([init, said('m1', FIRST), said('sub', SECOND, 'toolu_1'),
      round('Asked.', FIRST, { [OPUS]: modelEntry(1, 60, 12_000, 0, 700), 'claude-haiku-5-5': modelEntry(2, 40, 25_000, 0, 300) }), round('Done.', SECOND, {})]))

    expect(run.usage).toEqual({ input_tokens: 3, output_tokens: 100, cache_read_input_tokens: 37_000, cache_creation_input_tokens: 1_000,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1_000 } })
  })

  it('falls back to the usage of each result where Claude Code says no more', () => {
    expect(parseClaudeStream(jsonl([init, said('m1', FIRST), round('It runs.', FIRST), init, said('m2', SECOND), round('It passed.', SECOND)])).usage)
      .toEqual({ input_tokens: 3, output_tokens: 100, cache_read_input_tokens: 37_000, cache_creation_input_tokens: 1_000 })
  })

  it('is cut when a round after the last result has none, with what that round printed', () => {
    expect(parseClaudeStream(jsonl(ROUNDS.slice(0, -1)))).toMatchObject({ cut: true, usage: { input_tokens: 3, output_tokens: 100, cache_creation_input_tokens: 1_000 } })
    expect(parseClaudeStream(jsonl(ROUNDS.slice(0, -2)))).toMatchObject({ cut: true, usage: { output_tokens: 60 } })
    expect(parseClaudeStream(jsonl([...ROUNDS, said('sub', FIRST, 'toolu_1')])).cut).toBe(true)
    // Waiting on a background command is no round.
    expect(parseClaudeStream(jsonl(ROUNDS.slice(0, 4)))).not.toHaveProperty('cut')
  })

  it("of a compaction is its own calls' alone, which its usage leaves out, at their price", () => {
    const run = parseClaudeStream(jsonl(COMPACTION))

    expect(run).toMatchObject({ compacted: true, model: null, answer: '', status: 'ok', tool_calls: 0 })
    expect(run).not.toHaveProperty('cut')
    expect(run.usage).toEqual({ input_tokens: 100, output_tokens: 3_000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 3_000,
      cache_creation: { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 2_000 } })
    // Per million: 4 for input, 1.25 times that for a 5-minute write and twice for an hour's, 0.2 for a read, 20 for output.
    expect(costOf(OPUS, run.usage)).toBeCloseTo((100 * 4 + 1_000 * 5 + 2_000 * 8 + 100_000 * 0.2 + 3_000 * 20) / 1e6, 10)
  })

  it('of a compaction that cannot be told is that of a run that was cut', () => {
    expect(parseClaudeStream(jsonl(COMPACTION.map(({ model_usage_since_last_result: _, ...event }) => event)))).toMatchObject({ compacted: true, cut: true })
  })

  it('a stream with no compact_boundary has no compacted', () => {
    expect(parseClaudeStream(jsonl(COMPACTION.filter((event) => event.subtype !== 'compact_boundary')))).not.toHaveProperty('compacted')
    expect(parseClaudeStream(sample)).not.toHaveProperty('compacted')
  })
})
