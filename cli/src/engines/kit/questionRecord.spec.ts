/** Whether the call an answer is for still stands, by each engine's own record (questionRecord.ts, #6255). */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { questionControl as claude } from '../claude/questionControl.js'
import { questionControl as codex } from '../codex/questionControl.js'
import { askedStanding } from './questionRecord.js'

const at = '2026-12-24T01:00:00.000Z'
const item = (payload: object) => JSON.stringify({ timestamp: at, type: 'response_item', payload })
const event = (type: string) => JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type, reason: 'interrupted' } })
const said = (role: string, content: unknown) => JSON.stringify({ timestamp: at, type: role, message: { role, content } })
const engines = {
  codex: {
    control: codex,
    call: (id: string) => item({ type: 'function_call', name: 'exec_command', call_id: id, arguments: '{"cmd":"ls"}' }),
    result: (id: string, output = 'ok') => item({ type: 'function_call_output', call_id: id, output }),
    ended: event('turn_aborted'),
    // Codex says a command is complete again, after its output (evals/dial-skill/test-data/codex-code-mode.jsonl).
    after: (id: string) => JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', id } } }),
    // Words that name an end, in a record that is none.
    words: item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '"turn_aborted" "task_complete"' }] }),
  },
  claude: {
    control: claude,
    call: (id: string) => said('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }]),
    result: (id: string, output = 'ok') => said('user', [{ type: 'tool_result', tool_use_id: id, content: output }]),
    ended: said('user', [{ type: 'text', text: '[Request interrupted by user for tool use]' }]),
    after: (id: string) => JSON.stringify({ timestamp: at, type: 'attachment', attachment: { type: 'hook_success', hookEvent: 'PostToolUse', toolUseID: id } }),
    words: said('assistant', [{ type: 'text', text: '[Request interrupted by user]' }]),
  },
}

describe.each(Object.entries(engines))('%s: a call stands until its record says it is over', (_name, { control, call, result, ended, after, words }) => {
  let dir: string, transcriptPath: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'record-')); transcriptPath = join(dir, 'turn.jsonl') })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const standing = (lines: string[], end = '\n') => {
    writeFileSync(transcriptPath, lines.join('\n') + end)
    return control.standing({ transcriptPath, call: 'mine' })
  }

  it('over with its result, or the end of its turn', async () => {
    expect(await standing([call('mine'), result('mine')])).toBe('over')
    expect(await standing([call('mine'), result('mine'), call('next')])).toBe('over')
    expect(await standing([call('mine'), ended])).toBe('over')
  })

  it('over where a later line names it again', async () => {
    expect(await standing([call('mine'), result('mine'), after('mine')])).toBe('over')
    expect(await standing([call('mine'), result('mine'), after('mine'), call('next')])).toBe('over')
    expect(await standing([call('mine'), ended, after('mine')])).toBe('over')
  })

  it('open where its id was another call of the same record, long over', async () => {
    expect(await standing([call('mine'), result('mine'), call('mine')])).toBe('open')
    expect(await standing([call('mine'), result('mine'), ended, call('mine'), result('other')])).toBe('open')
    expect(await standing([call('mine'), result('mine'), call('mine'), result('mine')])).toBe('over')
  })

  it('over by what follows it, where its own line is past the window', async () => {
    expect(await standing([call('mine'), result('other', 'x'.repeat(300_000)), after('mine'), ended])).toBe('over')
  })

  it('open where only a longer id, or words, name it', async () => {
    expect(await standing([call('mine'), call('mine2'), result('mine2')])).toBe('open')
    expect(await standing([ended, call('other'), result('other', '"mine"')])).toBe('unknown')
  })

  it("open past another call's result, an earlier turn's end, and words that name an end", async () => {
    expect(await standing([call('mine')])).toBe('open')
    expect(await standing([ended, call('mine'), result('other'), words])).toBe('open')
  })

  it('open while the line that would end it is only half written', async () => {
    expect(await standing([call('mine'), result('mine').slice(0, -9)], '')).toBe('open')
  })

  it('unknown where the record is missing, behind, or no file', async () => {
    expect(await control.standing({ transcriptPath: join(dir, 'none.jsonl'), call: 'mine' })).toBe('unknown')
    expect(await control.standing({ transcriptPath: dir, call: 'mine' })).toBe('unknown')
    expect(await standing([call('other'), result('other')])).toBe('unknown')
  })

  it('unknown where the record is slow: an answer waits no longer for it', async () => {
    vi.useFakeTimers()
    try {
      const slow = askedStanding({ transcriptPath, call: 'mine' }, () => 'end', () => new Promise(() => {}))
      await vi.advanceTimersByTimeAsync(250)
      expect(await slow).toBe('unknown')
    } finally { vi.useRealTimers() }
  })

  it('reads the last of a long record, and no more', async () => {
    const long = result('other', 'x'.repeat(300_000))
    expect(await standing([long, call('mine'), result('mine')])).toBe('over')
    expect(await standing([call('mine'), long])).toBe('unknown')
  })
})

it("Claude Code's own hidden line ends no call, whatever its words", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'record-')), transcriptPath = join(dir, 'turn.jsonl')
  try {
    writeFileSync(transcriptPath, engines.claude.call('mine') + '\n'
      + JSON.stringify({ ...JSON.parse(engines.claude.ended), isMeta: true }) + '\n')
    expect(await claude.standing({ transcriptPath, call: 'mine' })).toBe('open')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
