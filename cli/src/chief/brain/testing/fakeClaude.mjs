#!/usr/bin/env node
/**
 * Claude Code's side of `--input-format stream-json --output-format stream-json`, as 2.1.358 writes it, with no model: the
 * question says what happens. `say X` answers X, `slow` begins and waits to be interrupted, `deaf` hears no interrupt,
 * `die` ends the process, `fail` is a model's error, `long` a conversation past its room, `holds N` counts N tokens,
 * `env NAME` and `args` show how it was started, `use X` thinks, uses a tool that answers X, and says so, `both X` says X in
 * the same breath as it calls a tool, `calls A B` calls `tell` for A, and while that runs writes the call for B. `muse X` writes X, then a thousand tokens of its thoughts, seventy a second, until it is
 * interrupted: what it had written stands in the conversation then, as with 2.1.358. `seek X` searches for X every half a second until then.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const out = (line) => process.stdout.write(`${JSON.stringify(line)}\n`)
const event = (one) => out({ type: 'stream_event', event: one })
const result = (more) => out({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', ...more })
let open = false
let asked = 0
const capture = process.env.HARNESSD_TEST_CHIEF_CAPTURE
const history = []
let musing, seeking
const THOUGHT = 'They said that somebody else decides this. That is an answer to what waits, so I should think about which tool to call. '

const answer = (text, tokens = 10) => {
  event({ type: 'message_start', message: { usage: { input_tokens: tokens, output_tokens: 1 } } })
  for (const part of text.match(/[^]{1,4}/g) ?? []) event({ type: 'content_block_delta', delta: { type: 'text_delta', text: part } })
  event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } })
  out({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
  result({ result: text })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    if (open !== 'slow' && !musing && !seeking) return
    open = false
    clearInterval(seeking)
    seeking = undefined
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } })
    if (musing) {
      clearInterval(musing.timer)
      out({ type: 'assistant', message: { content: [{ type: 'text', text: musing.wrote }] } })
      out({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } })
      musing = undefined
    }
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' })
    return
  }
  asked++
  if (capture) {
    // The model sees its system prompt and all the messages already in this session.
    const system = readFileSync(process.argv[process.argv.indexOf('--system-prompt-file') + 1], 'utf8')
    history.push(message.message)
    writeFileSync(capture, JSON.stringify({ system, messages: history }))
    const text = '<say>Fine.</say>'
    history.push({ role: 'assistant', content: text })
    answer(text)
    return
  }
  const [word, ...rest] = message.message.content.split(' ')
  const text = rest.join(' ')
  if (word === 'say') answer(text)
  else if (word === 'count') answer(String(asked))
  else if (word === 'counts-at-end') {
    event({ type: 'message_start', message: {} })
    result({ result: text, usage: { cache_read_input_tokens: 0, input_tokens: 20, output_tokens: 8 } })
  }
  else if (word === 'cached') {
    const usage = { input_tokens: 40, cache_creation_input_tokens: 60, cache_read_input_tokens: 9001 }
    event({ type: 'message_start', message: { usage: { ...usage, output_tokens: 1 } } })
    event({ type: 'message_delta', usage: { ...usage, output_tokens: 5 } })
    event({ type: 'message_delta', usage: { ...usage, output_tokens: 25 } })
    result({ result: text, usage: { ...usage, output_tokens: 25 } })
  }
  else if (word === 'holds') answer('ok', Number(text))
  else if (word === 'env') answer(process.env[text] ?? '(none)')
  else if (word === 'args') answer(JSON.stringify(process.argv.slice(2)))
  else if (word === 'use') {
    // Each block in pieces first, then whole, as Claude Code tells of them.
    event({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
    for (const thinking of ['I should ', 'look it up.']) event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } })
    out({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'I should look it up.' }] } })
    event({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })
    event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Looking.' } })
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking.' }] } })
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__chief__search', input: { words: text } }] } })
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: `found ${text}` }] }] } })
    answer(`It is ${text}.`)
  } else if (word === 'calls') {
    event({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    const call = (agent) => {
      event({ type: 'content_block_start', content_block: { type: 'tool_use', id: `c${agent}`, name: 'mcp__chief__tell', input: {} } })
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `c${agent}`, name: 'mcp__chief__tell', input: { agents: [agent] } }] } })
      event({ type: 'content_block_stop' })
    }
    const [first, ...others] = text.split(' ')
    call(first)
    setTimeout(() => {
      for (const agent of others) call(agent)
      event({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } })
      event({ type: 'message_stop' })
      for (const agent of [first, ...others]) out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `c${agent}`, content: [{ type: 'text', text: 'Done.' }] }] } })
      answer('Both have it.')
    }, 60)
  } else if (word === 'both') {
    event({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't2', name: 'mcp__chief__decide', input: {} } })
    event({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })
    event({ type: 'content_block_delta', delta: { type: 'text_delta', text } })
    event({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } })
    answer('It said no.')
  } else if (word === 'muse') {
    const parts = `${text}${text && ' '}${THOUGHT.repeat(34)}`.match(/[^]{1,4}/g).slice(0, 1_000)
    event({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    musing = { wrote: '', timer: setInterval(() => {
      const part = parts.shift()
      if (part === undefined) {
        const { wrote } = musing
        clearInterval(musing.timer)
        musing = undefined
        out({ type: 'assistant', message: { content: [{ type: 'text', text: wrote }] } })
        return result({ result: wrote })
      }
      musing.wrote += part
      event({ type: 'content_block_delta', delta: { type: 'text_delta', text: part } })
    }, 14) }
  } else if (word === 'seek') {
    let n = 0
    const search = () => {
      const id = `s${++n}`
      event({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
      event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name: 'mcp__chief__search', input: {} } })
      setTimeout(() => {
        if (!seeking) return
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'mcp__chief__search', input: { words: text } }] } })
        out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'Answer now.' }] }] } })
      }, 200)
    }
    seeking = setInterval(search, 500)
    search()
  } else if (word === 'die') process.exitCode = 3, process.stdin.destroy()
  // As 2.1.358 tells it, 2.3 s after the ask: then two tries more, and its end after five seconds.
  else if (word === 'refused') out({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 2, retry_delay_ms: 1146, error_status: 401, error: 'authentication_failed' })
  else if (word === 'busy') out({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 2, retry_delay_ms: 30000, error_status: 429, error: 'rate_limit' })
  else if (word === 'fail') result({ is_error: true, result: 'API Error: 529 Overloaded', terminal_reason: 'api_error' })
  else if (word === 'long') result({ is_error: true, result: 'Prompt is too long', terminal_reason: 'prompt_too_long' })
  else {
    open = word
    event({ type: 'message_start', message: { usage: { input_tokens: 10 } } })
    event({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'one' } })
  }
})
