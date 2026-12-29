import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { copilotOwnLine, forEachLine, lineNormalizer, lineTime, museOwnStream, skipPredicate } from './transcriptReader.js'
import { TurnCollector, type IndexedTurn } from './sessionSearch/turns.js'

const dirs: string[] = []
function file(content: string | Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-search-'))
  dirs.push(dir)
  const path = join(dir, 'transcript.jsonl')
  writeFileSync(path, content)
  return path
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

async function lines(path: string, start = 0, skip?: (head: string) => boolean) {
  const seen: Array<[number, string]> = []
  const { end } = await forEachLine(path, start, ({ text, offset }) => { seen.push([offset, text]) }, { skip })
  return { seen, end }
}

/** Turns from a transcript, through the engine's own normalizer — with or without the output skip. */
async function turnsOf(engine: string, path: string, skip: boolean): Promise<IndexedTurn[]> {
  const normalize = lineNormalizer(engine, 'session-1')!
  const collector = new TurnCollector(0)
  await forEachLine(path, 0, ({ text, offset }) => collector.feed(normalize(text), offset, lineTime(text)), {
    skip: skip ? skipPredicate(engine) : null,
  })
  const { closed, open } = collector.finish()
  return open ? [...closed, open] : closed
}

const at = (minute: number) => `2026-09-20T10:${String(minute).padStart(2, '0')}:00.000Z`
const claude = {
  prompt: (text: string, minute: number) => JSON.stringify({ type: 'user', uuid: `u${minute}`, timestamp: at(minute), message: { role: 'user', content: text } }),
  toolUse: (id: string, command: string, minute: number) => JSON.stringify({ type: 'assistant', uuid: `a${minute}`, timestamp: at(minute), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }], stop_reason: 'tool_use' } }),
  toolResult: (id: string, output: string, minute: number) => JSON.stringify({ type: 'user', uuid: `r${minute}`, timestamp: at(minute), message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content: output }] } }),
  answer: (text: string, minute: number) => JSON.stringify({ type: 'assistant', uuid: `b${minute}`, timestamp: at(minute), message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } }),
}
const codex = {
  line: (minute: number, type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: at(minute), type, payload }),
}

describe('forEachLine', () => {
  it('keeps a borrowed descriptor and finite snapshot when its pathname is replaced and its file grows', async () => {
    const long = 'x'.repeat(1024 * 1024 + 17)
    const original = `first\n${long}\nsecond\n`, path = file(original), handle = await open(path, 'r+')
    const seen: string[] = []
    try {
      const result = await forEachLine(path, 0, async ({ text }) => {
        seen.push(text)
        if (seen.length === 1) {
          renameSync(path, path + '.retained')
          writeFileSync(path, 'Foreign conversation\n')
          await handle.write('Appended after selection\n', Buffer.byteLength(original))
        }
      }, { handle, end: Buffer.byteLength(original) })
      expect(seen).toEqual(['first', long, 'second'])
      expect(result.end).toBe(Buffer.byteLength(original))
      expect((await handle.stat()).size).toBeGreaterThan(result.end)
    } finally { await handle.close() }
  })

  it.each(['visitor throws', 'reader stops'])('leaves descriptor ownership with the caller when the %s', async fault => {
    const path = file('first\nsecond\n'), handle = await open(path, 'r')
    try {
      const pending = forEachLine(path, 0, () => { throw Error('visitor failed') }, {
        handle, end: 13, shouldStop: () => fault === 'reader stops',
      })
      if (fault === 'visitor throws') await expect(pending).rejects.toThrow('visitor failed')
      else expect(await pending).toEqual({ end: 0 })
      expect((await handle.stat()).isFile()).toBe(true)
    } finally { await handle.close() }
  })

  it('reports each complete line with its byte offset and leaves a partial last line for later', async () => {
    const path = file('first\nsécond\nthird-without-newline')
    const { seen, end } = await lines(path)
    expect(seen).toEqual([[0, 'first'], [6, 'sécond']])
    expect(end).toBe(Buffer.byteLength('first\nsécond\n'))
    expect((await lines(path, end)).seen).toEqual([])
  })

  it('resumes from an offset and reads lines longer than one read chunk', async () => {
    const long = 'x'.repeat(3 * 1024 * 1024)
    const path = file(`a\n${long}\nb\n`)
    const { seen, end } = await lines(path)
    expect(seen.map(([offset, text]) => [offset, text.length])).toEqual([[0, 1], [2, long.length], [long.length + 3, 1]])
    expect((await lines(path, 2)).seen.map(([, text]) => text.length)).toEqual([long.length, 1])
    expect(end).toBe(long.length + 5)
  })

  it('drops a skipped line unread and keeps counting offsets through it', async () => {
    const path = file(`keep 1\nDROP ${'y'.repeat(2 * 1024 * 1024)}\nkeep 2\n`)
    const { seen } = await lines(path, 0, (head) => head.startsWith('DROP'))
    expect(seen.map(([, text]) => text)).toEqual(['keep 1', 'keep 2'])
    expect(seen[1][0]).toBe(7 + 5 + 2 * 1024 * 1024 + 1)
  })
})

describe('lineTime', () => {
  it('reads the record time wherever the field sits', () => {
    expect(lineTime(claude.answer('hi', 3))).toBe(Date.parse(at(3)))
    expect(lineTime('{"type":"x"}')).toBeNull()
    // Grok: epoch seconds; Muse: microseconds; Antigravity: an ISO created_at.
    expect(lineTime('{"timestamp":1790500000,"method":"session/update"}')).toBe(1790500000000)
    expect(lineTime('{"id":"r","recorded_at":1790500000123456,"sequence":1}')).toBe(1790500000123)
    expect(lineTime('{"step":3,"created_at":"2026-09-27T10:00:00Z"}')).toBe(Date.parse('2026-09-27T10:00:00Z'))
    expect(lineTime('{"timestamp":"not a date at all"}')).toBeNull()
  })
})

describe('skipping tool output', () => {
  it('leaves Claude turns exactly as the normalizer reads them in full', async () => {
    const path = file([
      claude.prompt('Why does the dial scroll jump?', 0),
      claude.toolUse('t1', 'rg scroll devices/dial', 1),
      claude.toolResult('t1', 'devices/dial/src/ui.c:120 scroll_by(...)\n'.repeat(2000), 2),
      claude.answer('The scroll delta is doubled in ui.c.', 3),
      claude.prompt('fix it', 4),
      claude.answer('Fixed and flashed.', 5),
    ].join('\n') + '\n')
    const full = await turnsOf('claude', path, false)
    expect(await turnsOf('claude', path, true)).toEqual(full)
    expect(full.map((turn) => [turn.ask, turn.answer, turn.tools, turn.at])).toEqual([
      ['Why does the dial scroll jump?', 'The scroll delta is doubled in ui.c.', 'Bash rg scroll devices/dial', Date.parse(at(0))],
      ['fix it', 'Fixed and flashed.', '', Date.parse(at(4))],
    ])
  })

  it('leaves Codex turns exactly as the normalizer reads them in full', async () => {
    const path = file([
      codex.line(0, 'session_meta', { id: 'session-1', cwd: '/work/app' }),
      codex.line(1, 'event_msg', { type: 'task_started' }),
      codex.line(1, 'event_msg', { type: 'user_message', message: 'summarize the retention cohorts' }),
      codex.line(2, 'response_item', { type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking' }] }),
      codex.line(3, 'response_item', { type: 'function_call', call_id: 'c1', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'python3 cohorts.py'] }) }),
      codex.line(4, 'response_item', { type: 'function_call_output', call_id: 'c1', output: 'row\n'.repeat(5000) }),
      codex.line(5, 'event_msg', { type: 'agent_message', message: 'Day-7 retention is 35%.' }),
      codex.line(5, 'event_msg', { type: 'token_count', info: {} }),
      codex.line(6, 'event_msg', { type: 'task_complete' }),
    ].join('\n') + '\n')
    const full = await turnsOf('codex', path, false)
    expect(await turnsOf('codex', path, true)).toEqual(full)
    expect(full).toHaveLength(1)
    expect(full[0]).toMatchObject({ ask: 'summarize the retention cohorts', answer: 'Day-7 retention is 35%.' })
    expect(full[0].tools).toContain('python3 cohorts.py')
  })

  it('has no normalizer for engines whose history is not a JSONL file', () => {
    for (const engine of ['opencode', 'kilo', 'hermes', 'devin', 'terminal']) expect(lineNormalizer(engine, 's')).toBeNull()
  })
})

describe("the person's words outside Claude's prompt records", () => {
  const queued = (prompt: unknown, minute: number, commandMode = 'prompt', origin = 'human') => JSON.stringify({
    type: 'attachment', uuid: `q${minute}`, timestamp: at(minute),
    attachment: { type: 'queued_command', prompt, commandMode, origin: { kind: origin }, humanTurn: true },
  })
  /** Lines Claude Code 2.1.358 wrote itself, whole but for the masked working folder. */
  const recorded = (name: string) => fileURLToPath(new URL(`./__fixtures__/claude-2.1.358-${name}.jsonl`, import.meta.url))
  const meta = (text: string, minute: number) => JSON.stringify({ type: 'user', isMeta: true, uuid: `m${minute}`, timestamp: at(minute), message: { role: 'user', content: text } })

  it('indexes a message typed while the agent worked, and a /goal, as asks', async () => {
    const path = file([
      claude.prompt('cmd p search results are not good', 0),
      claude.answer('Looking at how Cmd-P ranks rows.', 1),
      queued('are we doing keyword search, vector search or embeddings?', 2),
      claude.answer('Keyword search over names only, today.', 3),
      queued([{ type: 'text', text: '[Image #1] this row' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }], 4),
      meta('A session-scoped Stop hook is now active with condition: "build the best search engine across all "the" machines". Briefly acknowledge the goal, then immediately start.', 5),
      claude.answer('On it.', 6),
    ].join('\n') + '\n')
    const turns = await turnsOf('claude', path, true)
    expect(turns.map((turn) => [turn.ask, turn.answer])).toEqual([
      ['cmd p search results are not good', 'Looking at how Cmd-P ranks rows.'],
      ['are we doing keyword search, vector search or embeddings?', 'Keyword search over names only, today.'],
      ['[Image #1] this row', ''],
      ['build the best search engine across all "the" machines', 'On it.'],
    ])
  })

  it('indexes the same words sent twice while the agent worked as two asks', async () => {
    const turns = await turnsOf('claude', recorded('two-alike'), true)
    expect(turns.map((turn) => [turn.ask, turn.at])).toEqual([
      ['go on', Date.parse('2026-12-24T22:03:28.333Z')],
      ['go on', Date.parse('2026-12-24T22:03:28.963Z')],
    ])
  })

  it("indexes a message in the words of the turn's own prompt, sent before any answer, as an ask of its own", async () => {
    // A command and its result stood between the two lines, and no answer's text.
    const turns = await turnsOf('claude', recorded('prompt-again'), true)
    expect(turns.map((turn) => [turn.ask, turn.at])).toEqual([
      ['T21: go on with it', Date.parse('2026-12-24T22:03:44.321Z')],
      ['T21: go on with it', Date.parse('2026-12-24T22:03:46.517Z')],
    ])
  })

  it('reads a message typed while the agent worked once, a picture beside it or not', () => {
    const normalize = lineNormalizer('claude', 'session-1')!
    normalize(claude.prompt('look at the rows', 0))
    const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
    for (const prompt of ['this row', [{ type: 'text', text: '[Image #1] this row' }, picture]]) {
      expect(normalize(queued(prompt, 1)).map((event) => event.type)).toEqual(['user_message'])
    }
  })

  it('files a hand-back under the agent and leaves task notifications and other bookkeeping out', async () => {
    const path = file([
      claude.prompt('audit the dial', 0),
      queued('<task-notification><task-id>b1</task-id><summary>done</summary></task-notification>', 1, 'task-notification', 'task-notification'),
      queued('<agent-message from="a1">[Subagent hand-back] found 3 scroll bugs</agent-message>', 2, 'prompt', 'peer'),
      queued('Goal set: build the best search engine', 2, 'prompt', 'auto-continuation'),
      meta('Goal check-in: «build the best search engine»', 3),
      meta('Base directory for this skill: /skills/review', 4),
      claude.answer('Fixing the three bugs.', 5),
    ].join('\n') + '\n')
    const turns = await turnsOf('claude', path, true)
    expect(turns.map((turn) => turn.ask)).toEqual(['audit the dial', ''])
    expect(turns[1].answer).toContain('found 3 scroll bugs')
    expect(turns[1].answer).toContain('Fixing the three bugs.')
    const text = JSON.stringify(turns)
    expect(text).not.toContain('task-notification')
    expect(text).not.toContain('Goal check-in')
    expect(text).not.toContain('Goal set')
    expect(text).not.toContain('Base directory')
  })
})

describe("engines' own lines", () => {
  it('indexes the same words sent twice into an Antigravity turn that waits as two asks', async () => {
    // Recorded up to the message typed while it waits; the second is that recorded line again, two seconds later.
    const recorded = readFileSync(new URL('./__fixtures__/agy-1.6.3-message-while-waiting.jsonl', import.meta.url), 'utf8')
      .split('\n').slice(0, 5)
    const again = recorded[4].replace('"step_index": 4', '"step_index": 5').replaceAll('14:30:01Z', '14:30:03Z')
    const turns = await turnsOf('agy', file([...recorded, again].join('\n') + '\n'), true)
    expect(turns.slice(1).map((turn) => [turn.ask, turn.at])).toEqual([
      ['hello there', Date.parse('2026-12-23T14:30:01Z')],
      ['hello there', Date.parse('2026-12-23T14:30:03Z')],
    ])
  })

  it("keeps a Muse session's own stream, and records that name none", () => {
    expect(museOwnStream('{"stream":{"kind":"session","id":"s1"},"payload":{}}', 's1')).toBe(true)
    expect(museOwnStream('{"stream":{"kind":"session","id":"child"},"payload":{}}', 's1')).toBe(false)
    expect(museOwnStream('{"payload":{}}', 's1')).toBe(true)
  })

  it("keeps Copilot's own events, not a sub-agent's or a prompt nobody typed", () => {
    expect(copilotOwnLine('{"type":"assistant.message","data":{"content":"hi"}}')).toBe(true)
    expect(copilotOwnLine('{"type":"assistant.message","agentId":"a1","data":{}}')).toBe(false)
    expect(copilotOwnLine('{"type":"assistant.message","agentId":"","data":{}}')).toBe(true)
    expect(copilotOwnLine('{"type":"user.message","data":{"content":"x","source":"skill-review"}}')).toBe(false)
    expect(copilotOwnLine('{"type":"user.message","data":{"content":"x","source":""}}')).toBe(true)
    expect(copilotOwnLine('{"type":"user.message","data":{"content":"x","source":"agent-a1"}}')).toBe(false)
    // Any other source is the person's: only skills and agents are left out.
    expect(copilotOwnLine('{"type":"user.message","data":{"content":"x","source":"cli"}}')).toBe(true)
    expect(copilotOwnLine('{"type":"user.message","data":{"content":"go on","isAutopilotContinuation":true}}')).toBe(false)
    expect(copilotOwnLine('{"type":"tool.call","data":{"source":"x"}}')).toBe(true)
    expect(copilotOwnLine('{"type":"user.message","data":{"source": half')).toBe(true)
    // Through the search reader: a sub-agent's answer is not the conversation's.
    const normalize = lineNormalizer('copilot', 'c1')!
    expect(normalize('{"type":"assistant.message","agentId":"a1","data":{"content":"sub"}}')).toEqual([])
    const muse = lineNormalizer('muse', 's1')!
    expect(muse('{"stream":{"kind":"session","id":"child"},"payload":{}}')).toEqual([])
  })
})
