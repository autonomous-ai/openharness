import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { CodexNormalizer, codexGoalOf, codexMessagesToEvents, codexTaskError, codexTurnMark, lastCodexTurnText, windowCodexLines } from './normalizer.js'
import type { CodexSubagentResolver } from './subagent.js'

const line = (type: string, payload: Record<string, unknown>) => JSON.stringify({ type, payload })

describe('Codex rollout normalizer', () => {
  const fixture = [
    line('session_meta', { id: 'codex-1', cli_version: '0.144.4', cwd: '/tmp/work' }),
    line('event_msg', { type: 'task_started', turn_id: 'turn-1' }),
    line('event_msg', { type: 'user_message', message: 'Change the API' }),
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'duplicate' }] }),
    line('response_item', { type: 'function_call', call_id: 'call-1', name: 'exec_command', arguments: '{"cmd":"npm test"}' }),
    line('response_item', { type: 'function_call_output', call_id: 'call-1', output: 'tests passed' }),
    line('event_msg', { type: 'agent_message', message: 'The API is updated.' }),
    line('event_msg', { type: 'task_complete', turn_id: 'turn-1' }),
  ]

  it('emits one live lifecycle and never duplicates response_item assistant text', () => {
    const normalizer = new CodexNormalizer('live')
    const events = fixture.flatMap((raw) => normalizer.ingest(raw))
    expect(events.map((event) => event.type)).toEqual([
      'turn_started', 'tool_start', 'tool_end', 'text_delta', 'turn_ended',
    ])
    expect(events.find((event) => event.type === 'text_delta')?.payload).toEqual({ content: 'The API is updated.' })
    expect(events.find((event) => event.type === 'tool_start')?.payload).toEqual({
      id: 'call-1',
      tool: 'Bash',
      input: { command: 'npm test' },
    })
    expect(normalizer.turnOpen).toBe(false)
  })

  it('replays user/tool/assistant events and appends done', () => {
    const events = codexMessagesToEvents(fixture)
    expect(events[0]).toEqual({ type: 'user_message', payload: { content: 'Change the API' } })
    expect(events.at(-1)).toEqual({ type: 'done', payload: { result: 'success' } })
  })

  it('deduplicates the compacted + token_count + context_compacted sequence', () => {
    const records = [
      line('compacted', { message: 'hidden' }),
      line('event_msg', { type: 'token_count', info: { total_token_usage: {} } }),
      line('event_msg', { type: 'context_compacted' }),
    ]
    const normalizer = new CodexNormalizer('live')
    const events = records.flatMap((raw) => normalizer.ingest(raw))
    expect(events.map((event) => event.type)).toEqual(['context_compact'])
    expect(codexMessagesToEvents(records).filter((event) => event.type === 'context_compact')).toHaveLength(1)
  })

  it('does not crash when a tool search result has no output field', () => {
    const normalizer = new CodexNormalizer('live')
    const events = [
      line('response_item', { type: 'tool_search_call', call_id: 'search-1' }),
      line('response_item', { type: 'tool_search_output', call_id: 'search-1', tools: [] }),
    ].flatMap((raw) => normalizer.ingest(raw))

    expect(events).toEqual([
      { type: 'tool_start', payload: { id: 'search-1', tool: 'tool_search', input: {} } },
      { type: 'tool_end', payload: { id: 'search-1', tool: 'tool_search', output: '', isError: false, summary: 'tool_search completed' } },
    ])
  })

  it('unwraps custom exec web calls into WebSearch cards', () => {
    const normalizer = new CodexNormalizer('live')
    const events = [
      line('response_item', {
        type: 'custom_tool_call',
        call_id: 'web-1',
        name: 'exec',
        input: 'const r = await tools.web__run({search_query:[{q:"BTC current price"}]}); text(r)',
      }),
      line('response_item', {
        type: 'custom_tool_call_output',
        call_id: 'web-1',
        output: [{ type: 'input_text', text: 'Search results' }],
      }),
    ].flatMap((raw) => normalizer.ingest(raw))

    expect(events).toEqual([
      { type: 'tool_start', payload: { id: 'web-1', tool: 'WebSearch', input: { query: 'BTC current price' } } },
      { type: 'tool_end', payload: { id: 'web-1', tool: 'WebSearch', output: 'Search results', isError: false, summary: 'Search results' } },
    ])
  })

  it('renders the harness web tools as the native WebSearch / WebFetch cards', () => {
    // Codex spells an MCP tool `mcp__<server>__<tool>` (its `non_prefixed_mcp_tool_names` feature is
    // off by default on 0.154.0), and a rollout may also split the pair into `name` + `namespace`
    // — both shapes were read off real rollouts on this machine.
    const normalizer = new CodexNormalizer('live')
    const events = [
      line('response_item', { type: 'function_call', call_id: 'ws-1', name: 'mcp__harness__web_search', arguments: '{"query":"BTC price","num_results":5}' }),
      line('response_item', { type: 'function_call_output', call_id: 'ws-1', output: '{"results":[]}' }),
      line('response_item', { type: 'function_call', call_id: 'wr-1', name: 'web_read', namespace: 'mcp__harness', arguments: '{"urls":["https://a.example/"]}' }),
      line('response_item', { type: 'function_call_output', call_id: 'wr-1', output: '{"results":[]}' }),
    ].flatMap((raw) => normalizer.ingest(raw))

    expect(events).toEqual([
      { type: 'tool_start', payload: { id: 'ws-1', tool: 'WebSearch', input: { query: 'BTC price', num_results: 5 } } },
      { type: 'tool_end', payload: { id: 'ws-1', tool: 'WebSearch', output: '{"results":[]}', isError: false, summary: '{"results":[]}' } },
      { type: 'tool_start', payload: { id: 'wr-1', tool: 'WebFetch', input: { urls: ['https://a.example/'], url: 'https://a.example/' } } },
      { type: 'tool_end', payload: { id: 'wr-1', tool: 'WebFetch', output: '{"results":[]}', isError: false, summary: '{"results":[]}' } },
    ])
  })

  it('unwraps a code-mode call to the harness web tools the same way', () => {
    // In code mode every tool is a JS identifier on `tools`, MCP tools included:
    // `await tools.mcp__harness__web_search({...})` (the binary's own tool-listing prose, 0.154.0).
    const normalizer = new CodexNormalizer('live')
    const events = [
      line('response_item', {
        type: 'custom_tool_call',
        call_id: 'web-2',
        name: 'exec',
        input: 'const r = await tools.mcp__harness__web_search({query:"ETH price", num_results: 3}); text(r)',
      }),
      line('response_item', {
        type: 'custom_tool_call',
        call_id: 'web-3',
        name: 'exec',
        input: 'const r = await tools.mcp__harness__web_read({urls:["https://a.example/", \'https://b.example/\']}); text(r)',
      }),
    ].flatMap((raw) => normalizer.ingest(raw))

    expect(events).toEqual([
      { type: 'tool_start', payload: { id: 'web-2', tool: 'WebSearch', input: { query: 'ETH price' } } },
      { type: 'tool_start', payload: { id: 'web-3', tool: 'WebFetch', input: { url: 'https://a.example/, https://b.example/' } } },
    ])
  })

  it('normalizes update_plan and hides internal deferred-tool discovery', () => {
    const normalizer = new CodexNormalizer('live')
    const events = [
      line('response_item', {
        type: 'custom_tool_call',
        call_id: 'discover-1',
        name: 'exec',
        input: 'text(ALL_TOOLS.map(x => x.name).filter(n => /todo/i.test(n)).join("\\n"))',
      }),
      line('response_item', { type: 'custom_tool_call_output', call_id: 'discover-1', output: 'update_plan' }),
      line('response_item', {
        type: 'custom_tool_call',
        call_id: 'plan-1',
        name: 'exec',
        input: 'const r = await tools.update_plan({plan:[{step:"Research BTC",status:"completed"},{step:"Write report",status:"in_progress"}]}); text(r)',
      }),
      line('response_item', { type: 'custom_tool_call_output', call_id: 'plan-1', output: 'Plan updated' }),
    ].flatMap((raw) => normalizer.ingest(raw))

    expect(events).toEqual([
      {
        type: 'tool_start',
        payload: {
          id: 'plan-1',
          tool: 'TodoWrite',
          input: {
            todos: [
              { content: 'Research BTC', status: 'completed' },
              { content: 'Write report', status: 'in_progress' },
            ],
          },
        },
      },
      { type: 'tool_end', payload: { id: 'plan-1', tool: 'TodoWrite', output: 'Plan updated', isError: false, summary: 'Plan updated' } },
    ])
  })

  it('keeps only the final answer of a turn that also carried commentary', () => {
    // Codex 0.149: each AgentMessage item carries `phase` — `commentary` on the way, `final_answer` at
    // the end. The recap read both and opened on "I'm about to ask you to choose a shape."
    const line = (obj: unknown): string => JSON.stringify(obj)
    const turn = [
      line({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'Text', text: 'Pick for me' }] } } }),
      line({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', phase: 'commentary', content: [{ type: 'Text', text: 'I’m about to ask you to choose a shape.' }] } } }),
      line({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', phase: 'final_answer', content: [{ type: 'Text', text: 'Square selected.' }] } } }),
    ]
    expect(lastCodexTurnText(turn)).toEqual({ userMessage: 'Pick for me', assistantText: 'Square selected.' })
    // No phases at all (an older rollout): every message is the answer, as before.
    const old = [
      line({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'Text', text: 'Pick for me' }] } } }),
      line({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: 'On it.' }] } } }),
      line({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: 'Square selected.' }] } } }),
    ]
    expect(lastCodexTurnText(old)).toEqual({ userMessage: 'Pick for me', assistantText: 'On it.\n\nSquare selected.' })
  })

  it('extracts the final user/assistant turn and uses stable line cursors', () => {
    expect(lastCodexTurnText(fixture)).toEqual({ userMessage: 'Change the API', assistantText: 'The API is updated.' })
    const window = windowCodexLines([...fixture, ...fixture], { limit: 4 })
    expect(window.oldestCursor).toMatch(/^codex:\d+$/)
    expect(window.hasMore).toBe(true)
  })

  it('never borrows a previous final answer for an unfinished goal turn', () => {
    const previous = [
      line('event_msg', { type: 'user_message', message: 'First task' }),
      line('event_msg', { type: 'agent_message', phase: 'final_answer', message: 'First task done.' }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text',
        text: '<codex_internal_context source="goal"><objective>Next task</objective></codex_internal_context>' }] }),
      line('event_msg', { type: 'agent_message', phase: 'commentary', message: 'Working on the next task.' }),
    ]
    expect(lastCodexTurnText(previous)).toBeNull()
    expect(lastCodexTurnText([...previous,
      line('event_msg', { type: 'agent_message', phase: 'final_answer', message: 'Next task done.' }),
    ])).toEqual({ userMessage: '/goal Next task', assistantText: 'Next task done.' })
  })

  it('requires the final phase once the transcript supplies phases', () => {
    expect(lastCodexTurnText([
      line('event_msg', { type: 'user_message', message: 'Work' }),
      line('event_msg', { type: 'agent_message', message: 'An unphased intermediate update.' }),
      line('event_msg', { type: 'agent_message', phase: 'commentary', message: 'Still working.' }),
    ])).toBeNull()
  })

  it('maps Codex orchestration to a Task tree and deduplicates completion notifications', () => {
    const resolver: CodexSubagentResolver = () => ({
      events: [
        { type: 'tool_start', payload: { id: 'child-call', tool: 'Bash', input: { command: 'rg TODO' } } },
        { type: 'tool_end', payload: { id: 'child-call', tool: 'Bash', output: 'done', isError: false, summary: 'done' } },
      ],
      agentType: 'explorer',
      totalToolUseCount: 1,
      totalTokens: 321,
      totalDurationMs: 1_500,
    })
    const resolveSubagent = vi.fn(resolver)
    const childId = '019f35c1-8017-7391-beb4-06a01ceda2bd'
    const orchestration = [
      line('event_msg', { type: 'user_message', message: 'Inspect the code' }),
      line('response_item', {
        type: 'function_call',
        call_id: 'spawn-1',
        name: 'spawn_agent',
        arguments: JSON.stringify({ agent_type: 'explorer', message: 'description="API audit". Inspect the API.' }),
      }),
      line('response_item', {
        type: 'function_call_output',
        call_id: 'spawn-1',
        output: JSON.stringify({ agent_id: childId, nickname: 'Curie' }),
      }),
      line('response_item', {
        type: 'function_call',
        call_id: 'wait-1',
        name: 'wait_agent',
        arguments: JSON.stringify({ targets: [childId] }),
      }),
      line('response_item', {
        type: 'function_call_output',
        call_id: 'wait-1',
        output: JSON.stringify({ status: { [childId]: { completed: 'API audit complete' } } }),
      }),
      line('response_item', {
        type: 'message',
        role: 'user',
        content: [{
          type: 'input_text',
          text: `<subagent_notification>\n${JSON.stringify({ agent_path: childId, status: { completed: 'API audit complete' } })}\n</subagent_notification>`,
        }],
      }),
      line('event_msg', { type: 'task_complete' }),
    ]

    const normalizer = new CodexNormalizer('live', resolveSubagent)
    const events = orchestration.flatMap((raw) => normalizer.ingest(raw))

    expect(events.map((event) => event.type)).toEqual([
      'turn_started',
      'tool_start',
      'tool_start',
      'tool_end',
      'tool_end',
      'turn_ended',
    ])
    expect(events[1]).toEqual({
      type: 'tool_start',
      payload: {
        id: 'spawn-1',
        tool: 'Task',
        input: {
          subagent_type: 'explorer',
          name: 'Curie',
          title: 'API audit',
          description: 'Inspect the API.',
        },
      },
    })
    expect(events[2]).toEqual({
      type: 'tool_start',
      payload: {
        id: 'child-call',
        tool: 'Bash',
        input: { command: 'rg TODO' },
        parentToolUseId: 'spawn-1',
      },
    })
    expect(events[3].payload).toMatchObject({ parentToolUseId: 'spawn-1' })
    expect(events[4].payload).toMatchObject({
      id: 'spawn-1',
      tool: 'Task',
      isError: false,
      subagent: {
        agentId: childId,
        agentType: 'explorer',
        totalToolUseCount: 1,
        totalTokens: 321,
        totalDurationMs: 1_500,
      },
    })
    expect(resolveSubagent).toHaveBeenCalledOnce()
    expect(resolveSubagent).toHaveBeenCalledWith(childId)
    expect(events.some((event) => event.type === 'tool_start' && ['spawn_agent', 'wait_agent'].includes(event.payload.tool))).toBe(false)
  })

  it('closes a Task with an error when Codex rejects the spawn', () => {
    const normalizer = new CodexNormalizer('live', () => null)
    const events = [
      line('response_item', {
        type: 'function_call',
        call_id: 'spawn-failed',
        name: 'spawn_agent',
        arguments: JSON.stringify({ agent_type: 'worker', message: 'Do the work' }),
      }),
      line('response_item', {
        type: 'function_call_output',
        call_id: 'spawn-failed',
        output: 'Provide either message or items, but not both',
      }),
    ].flatMap((raw) => normalizer.ingest(raw))

    expect(events.map((event) => event.type)).toEqual(['tool_start', 'tool_end'])
    expect(events[1].payload).toMatchObject({ id: 'spawn-failed', tool: 'Task', isError: true })
  })

  it('uses the same Task tree contract for transcript replay', () => {
    const childId = '019f35c1-8017-7391-beb4-06a01ceda2bd'
    const resolveSubagent: CodexSubagentResolver = () => ({
      events: [],
      agentType: 'worker',
      totalToolUseCount: 0,
      totalTokens: 10,
      totalDurationMs: 25,
    })
    const events = codexMessagesToEvents([
      line('response_item', { type: 'function_call', call_id: 'spawn-replay', name: 'spawn_agent', arguments: '{"agent_type":"worker","message":"Build it"}' }),
      line('response_item', { type: 'function_call_output', call_id: 'spawn-replay', output: JSON.stringify({ agent_id: childId }) }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<subagent_notification>\n${JSON.stringify({ agent_path: childId, status: { completed: 'Built' } })}\n</subagent_notification>` }] }),
    ], resolveSubagent)

    expect(events.map((event) => event.type)).toEqual(['tool_start', 'tool_end', 'done'])
    expect(events[0].payload).toMatchObject({ tool: 'Task' })
    expect(events[1].payload).toMatchObject({ tool: 'Task', subagent: { agentId: childId } })
  })

  it('keeps parallel Task ordering identical between live watch and F5 replay', () => {
    const prompt = 'Run three echo agents in parallel'
    const childIds = [
      '019f8dae-e306-7b13-8b19-04e381787092',
      '019f8dae-e592-7823-9ebf-64940ee02c5d',
      '019f8dae-e5f4-7c11-90d1-600854063b2c',
    ]
    const fixture = [
      line('event_msg', { type: 'user_message', message: prompt }),
      line('event_msg', { type: 'agent_message', message: 'Launching three agents.' }),
      ...childIds.flatMap((childId, index) => [
        line('response_item', {
          type: 'function_call',
          call_id: `spawn-${index + 1}`,
          name: 'spawn_agent',
          arguments: JSON.stringify({
            agent_type: 'worker',
            message: `description="echo ${index + 1}". Run echo ${index + 1}.`,
          }),
        }),
        line('response_item', {
          type: 'function_call_output',
          call_id: `spawn-${index + 1}`,
          output: JSON.stringify({ agent_id: childId }),
        }),
      ]),
      line('response_item', {
        type: 'function_call',
        call_id: 'wait-all',
        name: 'wait_agent',
        arguments: JSON.stringify({ targets: childIds }),
      }),
      line('response_item', {
        type: 'function_call_output',
        call_id: 'wait-all',
        output: JSON.stringify({
          status: Object.fromEntries(childIds.map((childId, index) => [
            childId,
            { completed: String(index + 1) },
          ])),
        }),
      }),
      line('event_msg', { type: 'agent_message', message: 'All three agents completed.' }),
      line('event_msg', { type: 'task_complete' }),
    ]
    const resolver: CodexSubagentResolver = (childId) => ({
      events: [{
        type: 'tool_start',
        payload: { id: `bash-${childId}`, tool: 'Bash', input: { command: 'echo' } },
      }, {
        type: 'tool_end',
        payload: {
          id: `bash-${childId}`,
          tool: 'Bash',
          output: 'done',
          isError: false,
          summary: 'done',
        },
      }],
      agentType: 'worker',
      totalToolUseCount: 1,
      totalTokens: 10,
      totalDurationMs: 20,
    })
    const liveNormalizer = new CodexNormalizer('live', resolver)
    const liveEvents = fixture.flatMap((raw) => liveNormalizer.ingest(raw))
    const replayEvents = codexMessagesToEvents(fixture, resolver)
    const visualOrder = (events: typeof liveEvents) => events.flatMap((event) => {
      if (event.type === 'turn_started') return [`user:${event.payload.userMessage}`]
      if (event.type === 'user_message') return [`user:${event.payload.content}`]
      if (event.type === 'text_delta') return [`text:${event.payload.content}`]
      if (event.type === 'tool_start' && event.payload.tool === 'Task') {
        return [`task:${String((event.payload.input as { title?: string }).title ?? '')}`]
      }
      return []
    })

    expect(visualOrder(liveEvents)).toEqual(visualOrder(replayEvents))
    expect(visualOrder(liveEvents)).toEqual([
      `user:${prompt}`,
      'text:Launching three agents.',
      'task:echo 1',
      'task:echo 2',
      'task:echo 3',
      'text:All three agents completed.',
    ])
  })
})

describe('Codex `/goal` turns', () => {
  // Shape taken verbatim from a real rollout (019f7ee1…): a `/goal x` submission emits NO
  // `event_msg/user_message` at all — codex records it only as this injected context, and re-injects
  // the identical block to drive each continuation turn.
  const goalCtx = (objective: string) =>
    line('response_item', {
      type: 'message',
      role: 'user',
      content: [{
        type: 'input_text',
        text: `<codex_internal_context source="goal">\nContinue working toward the active thread goal.\n\n<objective>\n${objective}\n</objective>\n\nBudget:\n- Tokens used: 0\n</codex_internal_context>`,
      }],
    })
  const fixture = [
    line('event_msg', { type: 'task_started' }),
    goalCtx('lay gia BTC'),
    line('event_msg', { type: 'agent_message', message: 'done' }),
    line('event_msg', { type: 'task_complete' }),
    line('event_msg', { type: 'task_started' }),
    goalCtx('lay gia BTC'),
    line('event_msg', { type: 'agent_message', message: 'still going' }),
    line('event_msg', { type: 'task_complete' }),
  ]

  it('opens a turn on the goal context, labelling the submission verbatim', () => {
    const n = new CodexNormalizer('live')
    const events = fixture.flatMap((l) => n.ingest(l))
    const turns = events.filter((e) => e.type === 'turn_started' || e.type === 'turn_ended')

    // `/goal <objective>` must reproduce the injected prompt exactly — SessionInputController
    // fingerprints it, and a mismatch is what surfaced "The agent did not accept the message".
    expect(turns).toEqual([
      { type: 'turn_started', payload: { userMessage: '/goal lay gia BTC' } },
      { type: 'turn_ended', payload: {} },
      { type: 'turn_started', payload: { userMessage: 'Continuing goal: lay gia BTC' } },
      { type: 'turn_ended', payload: {} },
    ])
  })

  it('leads the recap with the goal instead of an empty prompt', () => {
    expect(lastCodexTurnText(fixture)).toEqual({
      userMessage: '/goal lay gia BTC',
      assistantText: 'still going',
    })
  })

  it('snaps a pagination window to the goal context', () => {
    const w = windowCodexLines(fixture, { limit: 3 })

    expect(w.window[0]).toBe(goalCtx('lay gia BTC'))
    expect(w.hasMore).toBe(true)
  })
})

describe('the tags in a message Codex writes itself', () => {
  const message = (text: string) => line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
  const goal = (body: string) => message(`<codex_internal_context source="goal">${body}</codex_internal_context>`)
  const done = JSON.stringify({ agent_path: 'child-1', status: { completed: 'Built' } })
  /** What a message closes after child-1 was launched. */
  const closes = (text: string) => {
    const normalizer = new CodexNormalizer('live')
    for (const raw of [
      line('event_msg', { type: 'task_started' }),
      line('response_item', { type: 'function_call', call_id: 'spawn-1', name: 'spawn_agent', arguments: JSON.stringify({ message: 'Build.' }) }),
      line('response_item', { type: 'function_call_output', call_id: 'spawn-1', output: JSON.stringify({ agent_id: 'child-1' }) }),
    ]) normalizer.ingest(raw)
    return normalizer.ingest(message(text)).map((event) => event.type)
  }

  it.each([
    ['space around it', '<objective> \n ship it\n </objective>', 'ship it'],
    ['an empty one', '<objective> \n </objective>', null],
    ['two: the first', '<objective>a</objective><objective>b</objective>', 'a'],
    ['a second opening tag, which is text', '<objective>a<objective>b</objective>', 'a<objective>b'],
    ['a closing tag before the opening one', '</objective><objective>a</objective>', 'a'],
    ['no closing tag', '<objective>a', null],
  ])('the objective of a goal: %s', (_name, body, objective) => { expect(codexGoalOf(goal(body))).toBe(objective) })

  it.each([
    ['closes its Task', `<subagent_notification>\n${done}\n</subagent_notification>`, ['tool_end']],
    ['is read with text around it', `a <subagent_notification>${done}</subagent_notification> b`, ['tool_end']],
    ['closes nothing when it is empty', '<subagent_notification> </subagent_notification>', []],
    ['closes nothing without its closing tag', `<subagent_notification>${done}`, []],
  ])('the notice of a subagent %s', (_name, text, events) => { expect(closes(text)).toEqual(events) })

  // On the test's own thread only vm can stop these two. The limit is generous: they ask for an answer, not a speed.
  it('the objective of a goal answers for a long text', () => {
    const raw = goal(`<objective>${' '.repeat(64_000)}x`)
    expect(runInNewContext('read()', { read: () => codexGoalOf(raw) }, { timeout: 5_000 })).toBeNull()
  }, 30_000)

  it('the notice of a subagent answers for a long text', () => {
    const text = `<subagent_notification>${' '.repeat(64_000)}x`
    expect(runInNewContext('read()', { read: () => closes(text) }, { timeout: 5_000 })).toEqual([])
  }, 30_000)
})

describe('codex turn failure', () => {
  // Verbatim from a real rollout: the turn ends, but with no agent message and the reason tucked into
  // task_complete — which is why the web used to show a turn that finished having said nothing.
  const TASK_COMPLETE_ERROR = JSON.stringify({
    type: 'event_msg',
    payload: {
      type: 'task_complete',
      turn_id: '019fb768-786b-7fd2-a6a2-be2dc690e580',
      last_agent_message: null,
      error: { message: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Aug 5th, 2026 11:09 AM." },
    },
  })

  it('reads the reason a turn failed', () => {
    expect(codexTaskError(TASK_COMPLETE_ERROR)).toMatch(/^You've hit your usage limit\./)
  })

  it('stays silent for a healthy turn, an interrupt, or anything else', () => {
    const ok = JSON.stringify({
      type: 'event_msg',
      payload: { type: 'task_complete', turn_id: 't1', last_agent_message: 'done' },
    })
    expect(codexTaskError(ok)).toBeNull()
    // A user interrupt is not a failure and carries no error of its own.
    expect(codexTaskError(JSON.stringify({ type: 'event_msg', payload: { type: 'turn_aborted' } }))).toBeNull()
    expect(codexTaskError(JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }))).toBeNull()
    expect(codexTaskError('not json')).toBeNull()
  })

  it('still ends the turn — the announcement is extra, not a replacement', () => {
    const normalizer = new CodexNormalizer('live')
    normalizer.ingest(JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Giá Ethereum mới nhất' } }))
    expect(normalizer.turnOpen).toBe(true)

    const events = normalizer.ingest(TASK_COMPLETE_ERROR)
    expect(events.some((e) => e.type === 'turn_ended')).toBe(true)
    expect(normalizer.turnOpen).toBe(false)
  })
})

/**
 * The SECOND rollout vocabulary.
 *
 * Codex writes two, and which one appears depends on the surface rather than the version — measured by
 * correlating `session_meta.originator` with `cli_version` over every rollout on a real machine:
 *
 *   codex-tui  0.146  →  user_message / agent_message
 *   codex-tui  0.147  →  item_completed wrapping item.type UserMessage / AgentMessage
 *   codex_exec 0.147  →  user_message / agent_message, still
 *
 * That last row is why the block above is not deleted: `codex exec` is what the recap, oneshot and router
 * pools run, so the old names keep arriving from the very version that changed the TUI. The regression
 * this pins cost every codex turn its device and web presence — no `Processing`, no stream, no recap and
 * empty history — while the pane itself looked perfectly normal.
 *
 * Records below are copied from a real 0.147 rollout, including the detail that only `AgentMessage`
 * capitalises its content part (`"Text"`) while `UserMessage` does not (`"text"`).
 */
describe('Codex rollout normalizer — the 0.147 TUI vocabulary', () => {
  const userItem = (text: string) => ({
    type: 'item_completed',
    item: { type: 'UserMessage', id: 'item-u1', content: [{ type: 'text', text, text_elements: [] }] },
  })
  const agentItem = (text: string, phase: string | null = 'final_answer') => ({
    type: 'item_completed',
    item: { type: 'AgentMessage', id: 'msg-a1', content: [{ type: 'Text', text }], phase },
  })

  const fixtureNew = [
    line('session_meta', { id: 'codex-2', cli_version: '0.147.0', originator: 'codex-tui', cwd: '/tmp/work' }),
    line('event_msg', { type: 'task_started', turn_id: 'turn-1' }),
    line('event_msg', userItem('Change the API')),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Change the API' }] }),
    line('response_item', { type: 'function_call', call_id: 'call-1', name: 'exec_command', arguments: '{"cmd":"npm test"}' }),
    line('response_item', { type: 'function_call_output', call_id: 'call-1', output: 'tests passed' }),
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'duplicate' }] }),
    line('event_msg', agentItem('The API is updated.')),
    line('event_msg', { type: 'task_complete', turn_id: 'turn-1' }),
  ]

  it('drives the SAME lifecycle the old vocabulary does', () => {
    const normalizer = new CodexNormalizer('live')
    const events = fixtureNew.flatMap((raw) => normalizer.ingest(raw))
    expect(events.map((event) => event.type)).toEqual([
      'turn_started', 'tool_start', 'tool_end', 'text_delta', 'turn_ended',
    ])
    expect(events.find((event) => event.type === 'turn_started')?.payload).toEqual({ userMessage: 'Change the API' })
    expect(normalizer.turnOpen).toBe(false)
  })

  it('reads the capitalised "Text" content part', () => {
    // The one asymmetry in the format. Matched case-sensitively, an assistant message arrives EMPTY
    // rather than missing — a turn that streams nothing looks like a slow model, not a bug.
    const normalizer = new CodexNormalizer('live')
    const events = fixtureNew.flatMap((raw) => normalizer.ingest(raw))
    expect(events.find((event) => event.type === 'text_delta')?.payload).toEqual({ content: 'The API is updated.' })
  })

  it('never double-counts a tool card against the response_item stream', () => {
    // `item_completed` also fires for CommandExecution / Reasoning / FileChange / Plan / Extension, all
    // of which duplicate records the normalizer ALREADY reads. Measured on a real 630-line rollout:
    // 87 function_call records and 74 CommandExecution items must still yield 87 tool cards, not 161.
    const normalizer = new CodexNormalizer('live')
    const events = [
      ...fixtureNew.slice(0, 5),
      line('event_msg', {
        type: 'item_completed',
        item: { type: 'CommandExecution', id: 'item-c1', command: 'npm test', status: 'completed' },
      }),
      ...fixtureNew.slice(5),
    ].flatMap((raw) => normalizer.ingest(raw))
    expect(events.filter((event) => event.type === 'tool_start')).toHaveLength(1)
    expect(events.filter((event) => event.type === 'tool_end')).toHaveLength(1)
  })

  it('streams every phase, the way the old vocabulary streamed every agent_message', () => {
    // `commentary` outnumbers `final_answer` 306 to 73 on real rollouts: it is codex's preamble, and the
    // old format emitted those as agent_message too. Dropping them would quietly shorten every answer.
    const normalizer = new CodexNormalizer('live')
    normalizer.ingest(line('event_msg', userItem('go')))
    const events = [
      line('event_msg', agentItem('Looking at the tests first.', 'commentary')),
      line('event_msg', agentItem('No phase here', null)),
      line('event_msg', agentItem('Done.')),
    ].flatMap((raw) => normalizer.ingest(raw))
    expect(events.map((e) => (e.payload as { content: string }).content)).toEqual([
      'Looking at the tests first.', 'No phase here', 'Done.',
    ])
    // The commentary says so, for whoever needs the answer alone (core/turns/ends.ts): the engine reader leaves it out of a turn's text.
    expect(events.map((e) => e.payload)).toEqual([
      { content: 'Looking at the tests first.', commentary: true }, { content: 'No phase here' }, { content: 'Done.' },
    ])
  })

  it('says commentary of the old vocabulary, flat in its message, as well', () => {
    const normalizer = new CodexNormalizer('live')
    normalizer.ingest(line('event_msg', { type: 'user_message', message: 'go' }))
    const events = [
      line('event_msg', { type: 'agent_message', phase: 'commentary', message: 'Working on it.' }),
      line('event_msg', { type: 'agent_message', phase: 'final_answer', message: 'Done.' }),
    ].flatMap((raw) => normalizer.ingest(raw))
    expect(events.map((e) => e.payload)).toEqual([{ content: 'Working on it.', commentary: true }, { content: 'Done.' }])
  })

  it('replays to the same history shape as the old vocabulary', () => {
    const events = codexMessagesToEvents(fixtureNew)
    expect(events[0]).toEqual({ type: 'user_message', payload: { content: 'Change the API' } })
    expect(events.at(-1)).toEqual({ type: 'done', payload: { result: 'success' } })
  })

  it('feeds the recap and the page boundary', () => {
    // lastCodexTurnText drives the device recap; windowCodexLines drives session_get pagination. Both
    // matched the old names only, so on 0.147 the recap went silent and paging scanned to line 0.
    expect(lastCodexTurnText(fixtureNew)).toEqual({
      userMessage: 'Change the API',
      assistantText: 'The API is updated.',
    })
    const windowed = windowCodexLines([...fixtureNew, ...fixtureNew], { limit: 3 })
    expect(windowed.window[0]).toBe(fixtureNew[2])   // the UserMessage line opens the page
    expect(windowed.hasMore).toBe(true)
  })
})

/**
 * Codex 0.160 runs sub-agents as "multi-agent v2" (`multi_agent_version: "v2"` in turn_context), and records
 * them in a vocabulary the Task tree never read (shapes measured on real 0.160.0 rollouts; text invented):
 *
 *   function_call        spawn_agent (namespace "collaboration"), args { task_name, agent_type, message }
 *   item_completed       SubAgentActivity { id: <spawn call id>, kind: "started", agent_thread_id, agent_path }
 *   function_call_output { "task_name": "/root/<name>" }  — no agent_id, no thread_id, no nickname
 *   agent_message        { author: "/root/<name>", recipient: "/root", content: [input_text "Message Type: …\n…Payload:\n<text>"] }
 *   item_completed       SubAgentActivity { kind: "completed", agent_thread_id, agent_path }
 *
 * and never the `<subagent_notification>` the v1 vocabulary closed a Task on. Read with v1's rules, the spawn's
 * output named no child, so every sub-agent Codex started closed at once as "Task failed: {"task_name":…}".
 */
describe('Codex sub-agents — the 0.160 multi-agent v2 vocabulary', () => {
  const childThread = '01a20000-1111-7222-8333-944445555666'
  const spawnCall = 'call_spawnScout0001'
  const message = (text: string, kind = 'FINAL_ANSWER') => line('response_item', {
    type: 'agent_message',
    author: '/root/scout',
    recipient: '/root',
    content: [
      { type: 'input_text', text: `Message Type: ${kind}\nTask name: /root\nSender: /root/scout\nPayload:\n${text}` },
      { type: 'encrypted_content', encrypted_content: 'gAAAA-invented' },
    ],
  })
  const spawned = [
    line('event_msg', { type: 'task_started', turn_id: 'turn-1' }),
    line('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'Send a scout to count the fixtures' }] } }),
    line('response_item', {
      type: 'function_call',
      namespace: 'collaboration',
      name: 'spawn_agent',
      call_id: spawnCall,
      arguments: JSON.stringify({ task_name: 'scout', agent_type: 'explorer', message: 'Count the fixtures under test/. Report the number.' }),
    }),
    line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: spawnCall, kind: 'started', agent_thread_id: childThread, agent_path: '/root/scout' } }),
    line('response_item', { type: 'function_call_output', call_id: spawnCall, output: JSON.stringify({ task_name: '/root/scout' }) }),
  ]
  const finished = [
    line('inter_agent_communication_metadata', { trigger_turn: false }),
    message('There are 12 fixtures.'),
    line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'subagent-completed-01a2', kind: 'completed', agent_thread_id: childThread, agent_path: '/root/scout' } }),
    line('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: 'The scout counted 12.' }], phase: 'final_answer' } }),
    line('event_msg', { type: 'task_complete', turn_id: 'turn-1' }),
  ]
  // The parent writing to its child mid-task: hidden like the other orchestration calls, and no result.
  const followUp = [
    line('response_item', { type: 'function_call', namespace: 'collaboration', name: 'send_message', call_id: 'call_nudge01', arguments: JSON.stringify({ target: 'scout', message: 'Include the snapshots.' }) }),
    line('event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'call_nudge01', kind: 'interacted', agent_thread_id: childThread, agent_path: '/root/scout' } }),
    line('response_item', { type: 'function_call_output', call_id: 'call_nudge01', output: '' }),
  ]
  const resolver: CodexSubagentResolver = () => ({ events: [], agentType: 'Goodall', totalToolUseCount: 2, totalTokens: 900, totalDurationMs: 4_000 })

  it('opens the Task when Codex starts the sub-agent, not a failure', () => {
    const normalizer = new CodexNormalizer('live', resolver)
    const events = spawned.flatMap((raw) => normalizer.ingest(raw))

    expect(events.map((event) => event.type)).toEqual(['turn_started', 'tool_start'])
    expect(events[1]).toEqual({
      type: 'tool_start',
      payload: {
        id: spawnCall,
        tool: 'Task',
        input: { subagent_type: 'explorer', name: 'scout', title: 'Count the fixtures under test/', description: 'Count the fixtures under test/. Report the number.' },
      },
    })
  })

  it('closes the Task when the sub-agent completes, with what it reported, keyed by its thread', () => {
    const resolveSubagent = vi.fn(resolver)
    const normalizer = new CodexNormalizer('live', resolveSubagent)
    const events = [...spawned, ...followUp, ...finished].flatMap((raw) => normalizer.ingest(raw))

    expect(events.map((event) => event.type)).toEqual(['turn_started', 'tool_start', 'tool_end', 'text_delta', 'turn_ended'])
    expect(events[2].payload).toMatchObject({
      id: spawnCall,
      tool: 'Task',
      isError: false,
      output: 'There are 12 fixtures.',
      subagent: { agentId: childThread, agentType: 'Goodall', totalToolUseCount: 2, totalTokens: 900, totalDurationMs: 4_000 },
    })
    expect(resolveSubagent).toHaveBeenCalledWith(childThread)
  })

  it('reports a final answer over a later progress message, and says completed when the child sent none', () => {
    const answered = new CodexNormalizer('live', resolver)
    const late = [...spawned, message('Final count: 12.'), message('Anything else?', 'MESSAGE'), ...finished.slice(2)]
      .flatMap((raw) => answered.ingest(raw))
    expect(late.find((event) => event.type === 'tool_end')?.payload).toMatchObject({ output: 'Final count: 12.', isError: false })

    const silent = new CodexNormalizer('live', resolver)
    const quiet = [...spawned, ...finished.slice(2)].flatMap((raw) => silent.ingest(raw))
    expect(quiet.find((event) => event.type === 'tool_end')?.payload).toMatchObject({ output: 'Subagent completed', isError: false })
  })

  it('replays the same Task to history', () => {
    const events = codexMessagesToEvents([...spawned, ...finished], resolver)
    const task = events.filter((event) => (event.type === 'tool_start' || event.type === 'tool_end') && event.payload.tool === 'Task')
    expect(task.map((event) => event.type)).toEqual(['tool_start', 'tool_end'])
    expect(task[1].payload).toMatchObject({ isError: false, output: 'There are 12 fixtures.', subagent: { agentId: childThread } })
  })

  it('still closes a Task by the child\'s path when its start was never read', () => {
    // An attach can fold from the spawn's output alone. The output names the child by its path, and the
    // completion carries the same path beside the thread id.
    const normalizer = new CodexNormalizer('live', resolver)
    const events = [spawned[2], spawned[4], ...finished.slice(0, 3)].flatMap((raw) => normalizer.ingest(raw))
    expect(events.map((event) => event.type)).toEqual(['tool_start', 'tool_end'])
    expect(events[1].payload).toMatchObject({ id: spawnCall, isError: false, output: 'There are 12 fixtures.', subagent: { agentId: '/root/scout' } })
  })
})

/**
 * Codex 0.160's non-blocking question (`request_user_input_async`, answered `{"accepted":true}` at once):
 * the person's answer comes back later as a user message, wrapped (shape measured on real 0.160.0 rollouts;
 * text invented):
 *
 *   <send_user_message_question_reply>
 *   [{"answer":"…","question":"…","questionItemId":"…"}]
 *   </send_user_message_question_reply>
 *
 * Read as typed text, that wrapper and its JSON were the person's message: in the live turn, the history,
 * the recap and search.
 */
describe('Codex 0.160 — the answer to a non-blocking question', () => {
  const reply = (answers: Array<Record<string, string>>) =>
    `<send_user_message_question_reply>\n${JSON.stringify(answers)}\n</send_user_message_question_reply>`
  const answered = reply([{ answer: 'Postgres', question: 'Which database should the service use?', questionItemId: '["q-1"]' }])
  const userItem = (text: string) => line('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id: 'u2', client_id: 'c2', content: [{ type: 'text', text, text_elements: [] }] } })
  const fixture = [
    line('event_msg', { type: 'task_started', turn_id: 'turn-1' }),
    userItem('Set up the service'),
    line('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: 'call_q1', arguments: JSON.stringify({ questions: [{ title: 'Which database should the service use?', options: ['Postgres', 'SQLite'] }] }) }),
    line('response_item', { type: 'function_call_output', call_id: 'call_q1', output: JSON.stringify({ accepted: true }) }),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: answered }] }),
    userItem(answered),
    line('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: 'Using Postgres.' }], phase: 'final_answer' } }),
    line('event_msg', { type: 'task_complete', turn_id: 'turn-1' }),
  ]

  it('reads as the question and the answer, live', () => {
    const normalizer = new CodexNormalizer('live')
    const starts = fixture.flatMap((raw) => normalizer.ingest(raw)).filter((event) => event.type === 'turn_started')
    expect(starts.map((event) => event.payload.userMessage)).toEqual(['Set up the service', 'Which database should the service use? → Postgres'])
  })

  it('reads the same in the history and the recap', () => {
    const history = codexMessagesToEvents(fixture).filter((event) => event.type === 'user_message')
    expect(history.map((event) => event.payload.content)).toEqual(['Set up the service', 'Which database should the service use? → Postgres'])
    expect(lastCodexTurnText(fixture)).toEqual({ userMessage: 'Which database should the service use? → Postgres', assistantText: 'Using Postgres.' })
  })

  it('puts several answers one to a line, and an answer without its question as just the answer', () => {
    const normalizer = new CodexNormalizer('live')
    const text = reply([{ answer: 'Postgres', question: 'Database?' }, { answer: 'Yes' }, { question: 'Skipped?', answer: ' ' }])
    expect(normalizer.ingest(userItem(text))).toEqual([{ type: 'turn_started', payload: { userMessage: 'Database? → Postgres\nYes' } }])
  })

  it('keeps what is inside a wrapper it cannot read, without the wrapper', () => {
    const normalizer = new CodexNormalizer('live')
    const text = '<send_user_message_question_reply>\nnot json\n</send_user_message_question_reply>'
    expect(normalizer.ingest(userItem(text))).toEqual([{ type: 'turn_started', payload: { userMessage: 'not json' } }])
    expect(new CodexNormalizer('live').ingest(userItem(reply([])))).toEqual([{ type: 'turn_started', payload: { userMessage: '[]' } }])
  })
})

describe('Codex tool_end exit codes', () => {
  const isError = (output: string, extra: object = {}, name = 'exec_command') => {
    const n = new CodexNormalizer('live')
    n.ingest(line('response_item', { type: 'function_call', call_id: 'c1', name, arguments: JSON.stringify({ cmd: 'ls' }) }))
    return (n.ingest(line('response_item', { type: 'function_call_output', call_id: 'c1', output, ...extra }))[0].payload as { isError: boolean }).isError
  }

  it('reads a non-zero exit as an error when no is_error or status says so', () => {
    expect(isError('Chunk ID: d9\nWall time: 0.3 seconds\nProcess exited with code 2\nOutput:\nboom')).toBe(true)
    expect(isError('Exit code: 1\nWall time: 0.1 seconds\nOutput:\nboom')).toBe(true)
    expect(isError('{"output":"boom","metadata":{"exit_code":1,"duration_seconds":0.1}}')).toBe(true)
  })
  it('leaves a non-shell tool alone, whatever its output says', () => {
    expect(isError('Exit code: 1\nOutput:\nboom', {}, 'mcp__x__run')).toBe(false)
    expect(isError('Process exited with code 2', {}, 'web_search')).toBe(false)
  })
  it('leaves a zero exit alone', () => {
    expect(isError('Process exited with code 0\nOutput:\nok')).toBe(false)
    expect(isError('Exit code: 0\nOutput:\nok')).toBe(false)
    expect(isError('{"output":"ok","metadata":{"exit_code":0}}')).toBe(false)
  })
})

describe('Codex tool_end outputTail', () => {
  const end = (output: string, name = 'exec_command') => {
    const n = new CodexNormalizer('live')
    n.ingest(line('response_item', { type: 'function_call', call_id: 'c1', name, arguments: JSON.stringify({ cmd: 'ls' }) }))
    return n.ingest(line('response_item', { type: 'function_call_output', call_id: 'c1', output }))[0].payload as { output: string; outputTail: string }
  }

  it('is on a shell result only', () => {
    expect('outputTail' in end('x')).toBe(true)
    expect('outputTail' in end('x', 'mcp__x__run')).toBe(false)
  })

  it('keeps the last 600 raw characters beside the clipped head', () => {
    const done = end('a'.repeat(4400) + 'z'.repeat(600))
    expect(done.output.startsWith('a'.repeat(2000))).toBe(true)
    expect(done.outputTail).toBe('z'.repeat(600))
  })

  it('is the output itself when it is 600 characters or fewer', () => {
    const done = end('Tests: 44 passed')
    expect(done.outputTail).toBe(done.output)
  })
})

describe('Codex: a turn the person stopped', () => {
  const say = (normalizer: CodexNormalizer, payload: object) => normalizer.ingest(JSON.stringify({ type: 'event_msg', payload }))

  // Codex writes `reason` on every turn_aborted, in snake case (TurnAbortReason, 0.144 and 0.169). Only Interrupted is
  // the person stopping the turn; a replaced turn, a review's end or a spent budget is the turn's plain end.
  it('a turn the person stopped ends as aborted, a finished one does not', () => {
    const normalizer = new CodexNormalizer('live')
    say(normalizer, { type: 'user_message', message: 'go' })
    expect(say(normalizer, { type: 'turn_aborted', reason: 'interrupted' }).at(-1)).toEqual({ type: 'turn_ended', payload: { aborted: true } })
    say(normalizer, { type: 'user_message', message: 'again' })
    expect(say(normalizer, { type: 'task_complete' }).at(-1)).toEqual({ type: 'turn_ended', payload: {} })
  })

  it.each([['replaced', 'replaced'], ['review_ended', 'review_ended'], ['budget_limited', 'budget_limited'], ['no reason', undefined]])(
    'a turn Codex ended for %s ends plainly', (_, reason) => {
      const normalizer = new CodexNormalizer('live')
      say(normalizer, { type: 'user_message', message: 'go' })
      expect(say(normalizer, { type: 'turn_aborted', reason }).at(-1)).toEqual({ type: 'turn_ended', payload: {} })
    })

  it('an abort with no turn open, or on a replay, ends nothing', () => {
    expect(say(new CodexNormalizer('live'), { type: 'turn_aborted' })).toEqual([])
    const replay = new CodexNormalizer('replay')
    say(replay, { type: 'user_message', message: 'go' })
    expect(say(replay, { type: 'turn_aborted' }).filter((event) => event.type === 'turn_ended')).toEqual([])
  })
})

// The devices read a rollout newest first when Codex died, to tell a turn it left open from one it ended (#5545): the
// newest record with a word is the task's state (lastAnswer.spec.ts readTurnOpen).
describe('codexTurnMark', () => {
  it('task_started opens a task', () => {
    expect(codexTurnMark(line('event_msg', { type: 'task_started', turn_id: 'turn-1' }))).toBe(true)
  })

  it('task_complete and turn_aborted end it', () => {
    expect(codexTurnMark(line('event_msg', { type: 'task_complete', turn_id: 'turn-1' }))).toBe(false)
    expect(codexTurnMark(line('event_msg', { type: 'turn_aborted', reason: 'interrupted' }))).toBe(false)
  })

  it('a message whose text names task_complete, a response item of that type, or a line that is not JSON: nothing', () => {
    expect(codexTurnMark(line('event_msg', { type: 'agent_message', message: '{"type":"task_complete"}' }))).toBeNull()
    expect(codexTurnMark(line('response_item', { type: 'task_complete' }))).toBeNull()
    expect(codexTurnMark(line('event_msg', { type: 'agent_message', message: 'working' }))).toBeNull()
    expect(codexTurnMark('not json')).toBeNull()
  })
})
