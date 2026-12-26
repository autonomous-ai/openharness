import { describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'
import { runInNewContext } from 'node:vm'
import { lastHermesTurnText, messageToEvents, newHermesTurnState, type HmMessage } from './normalizer.js'
import { hermesSessionSource, isHermesSubagentSession } from './reader.js'
import type { LiveEvent } from '../../lib/normalize.js'

/**
 * The six real `messages` rows of one hermes async fan-out (state.db, session 20260731_161017_999143,
 * ids 284–306): prompt → `delegate_task` with TWO tasks → dispatch ack → "đã launch" → the machine-written
 * `[ASYNC DELEGATION BATCH COMPLETE — deleg_3c9f8264]` row → the consolidated answer.
 */
function rows(): HmMessage[] {
  const p = fileURLToPath(new URL('../../lib/__fixtures__/hermes-async-delegation.json', import.meta.url))
  return JSON.parse(readFileSync(p, 'utf-8')) as HmMessage[]
}

function live(): LiveEvent[] {
  const state = newHermesTurnState()
  return rows().flatMap((m) => messageToEvents(m, state, 'live'))
}

describe('hermes async delegation', () => {
  it('fans ONE delegate_task call out to one row per task, each with its goal', () => {
    // Before this, two parallel sub-agents arrived as a single card whose only string was the tool name,
    // so the device list showed one row labelled "sub-agent" for the pair.
    const starts = live().filter((e): e is Extract<LiveEvent, { type: 'tool_start' }> =>
      e.type === 'tool_start' && e.payload.tool === 'Task')
    expect(starts).toHaveLength(2)
    const descs = starts.map((e) => String((e.payload.input as { description: string }).description))
    expect(descs[0]).toContain('.md')
    expect(descs[1]).toContain('.ts')
    // Distinct ids, or the second row would collapse onto the first.
    expect(new Set(starts.map((e) => (e.payload as { id: string }).id)).size).toBe(2)
  })

  it('does not tick the rows off on the dispatch ack', () => {
    // The ack is {"status":"dispatched","mode":"background",…} — the same trap as claude's launch ack.
    const events = live()
    const ackIndex = events.findIndex((e) => e.type === 'tool_end')
    expect(ackIndex).toBeGreaterThan(-1)
    expect(events.slice(0, ackIndex + 1).some((e) => e.type === 'subagent_finished')).toBe(false)
    // …and the ack's own id is not one of the rows, so nothing downstream can match it either.
    const rowIds = new Set(events.filter((e) => e.type === 'tool_start').map((e) => (e.payload as { id: string }).id))
    expect(rowIds.has((events[ackIndex].payload as { id: string }).id)).toBe(false)
  })

  it('finishes both rows off the batch-complete row, which starts no turn', () => {
    const events = live()
    const finished = events.filter((e) => e.type === 'subagent_finished')
    expect(finished).toHaveLength(2)
    expect(finished.every((e) => (e.payload as { status: string }).status === 'completed')).toBe(true)
    const rowIds = events.filter((e) => e.type === 'tool_start').map((e) => (e.payload as { id: string }).id)
    expect(finished.map((e) => (e.payload as { id: string }).id)).toEqual(rowIds)
    // ONE turn — the user's. The batch-complete row used to open a second one.
    const starts = events.filter((e) => e.type === 'turn_started')
    expect(starts).toHaveLength(1)
    expect(String((starts[0].payload as { userMessage: string }).userMessage)).not.toContain('ASYNC DELEGATION')
  })

  it('recaps the answer to what was ASKED, not the batch-complete boilerplate', () => {
    // Measured before the fix: `[recap] 20260731 summarizing · ask="[ASYNC DELEGATION BATCH COMPLETE …"`.
    const turn = lastHermesTurnText(rows())
    expect(turn?.userMessage).toContain('sub-agent SONG SONG')
    expect(turn?.userMessage).not.toContain('ASYNC DELEGATION')
    expect(turn?.assistantText).toContain('Tổng hợp kết quả từ 2 sub-agent')
  })

  it('closes the rows immediately when the dispatch is foreground or fails', () => {
    const state = newHermesTurnState()
    const events = [
      { id: 1, role: 'user', content: 'go', toolCallId: null, toolCalls: null, toolName: null, finishReason: null, reasoning: null },
      {
        id: 2, role: 'assistant', content: '', toolCallId: null, toolName: null, finishReason: 'tool_calls', reasoning: null,
        toolCalls: JSON.stringify([{ id: 'call_x', type: 'function', function: { name: 'delegate_task', arguments: JSON.stringify({ tasks: [{ goal: 'A' }, { goal: 'B' }] }) } }]),
      },
      { id: 3, role: 'tool', content: '{"status":"completed","mode":"foreground","count":2}', toolCallId: 'call_x', toolCalls: null, toolName: 'delegate_task', finishReason: null, reasoning: null },
    ].flatMap((m) => messageToEvents(m as HmMessage, state, 'live'))
    // No batch-complete row is coming for a foreground run, so nothing else could ever close these rows —
    // left open they would hold the turn's recap until the 10-minute backstop.
    expect(events.filter((e) => e.type === 'subagent_finished')).toHaveLength(2)
  })

  it('keeps the batch-complete row out of history replay too', () => {
    const state = newHermesTurnState()
    const replay = rows().flatMap((m) => messageToEvents(m, state, 'replay'))
    const prompts = replay.filter((e) => e.type === 'user_message').map((e) => String((e.payload as { content: string }).content))
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).not.toContain('ASYNC DELEGATION')
  })
})

describe('the tasks a batch-complete row names', () => {
  /** How each of three tasks ended. One the row does not name ends as `completed`, so the cases use other words. */
  const ended = (text: string): string[] => {
    const state = newHermesTurnState()
    state.delegations.set('deleg_1', ['a', 'b', 'c'])
    const row = {
      id: 1, role: 'user', content: `[ASYNC DELEGATION BATCH COMPLETE — deleg_1]\n${text}`,
      toolCallId: null, toolCalls: null, toolName: null, finishReason: null, reasoning: null,
    }
    return messageToEvents(row as HmMessage, state, 'live').map((e) => {
      const { id, status } = e.payload as { id: string; status: string }
      return `${id} ${status}`
    })
  }
  const none = ['a completed', 'b completed', 'c completed']

  it.each([
    ['a row of its own for each', '--- ✓ TASK 1/2: x (status=failed, api_calls=3, 18.27s) ---\ntext\n--- ✗ TASK 2/2: y (status=timed_out) ---',
      ['a failed', 'b timed_out', 'c completed']],
    ['tasks out of order', '--- TASK 3/3: x (status=failed) --- --- TASK 1/3: y (status=error) ---', ['c failed', 'a error', 'b completed']],
    ['a task named twice: the first counts', '--- TASK 1/3: x (status=failed) --- --- TASK 1/3: y (status=error) ---',
      ['a failed', 'b completed', 'c completed']],
    ['a mark of three characters', '--- [x] TASK 1/3: x (status=failed) ---', ['a failed', 'b completed', 'c completed']],
    ['a mark with space in it, and line breaks', '---\n\n x\ty \n TASK\n 1/3: x (status=failed)\n\n---', ['a failed', 'b completed', 'c completed']],
    ['more than three dashes', '------- TASK 1/3: x (status=failed) ---', ['a failed', 'b completed', 'c completed']],
    ['no space at all', '---TASK 1/3:(status=failed)---', ['a failed', 'b completed', 'c completed']],
    ['a goal over several lines', '--- TASK 1/3: x\ny (z)\n(status=failed) ---', ['a failed', 'b completed', 'c completed']],
    ['a status in the goal, no dashes after it', '--- TASK 1/3: x (status=error) y (status=failed) ---', ['a failed', 'b completed', 'c completed']],
    ['a status in the goal that never closes', '--- TASK 1/3: x (status=error y (status=failed) ---', ['a error', 'b completed', 'c completed']],
    ['a status that is no word', '--- TASK 1/3: x (status=1) --- (status=failed) ---', ['a failed', 'b completed', 'c completed']],
    ['a task with no status: the next one is read as its own', '--- TASK 1/3: x --- --- TASK 2/3: y (status=failed) ---',
      ['a failed', 'b completed', 'c completed']],
    ['dashes that close one task and would open the next', '--- TASK 1/3: x (status=failed) --- TASK 2/3: y (status=error) ---',
      ['a failed', 'b completed', 'c completed']],
  ])('reads %s', (_name, text, expected) => { expect(ended(text)).toEqual(expected) })

  it.each([
    ['nothing', ''],
    ['a mark of four characters', '--- [xy] TASK 1/3: x (status=failed) ---'],
    ['a mark over two lines', '--- x\ny TASK 1/3: x (status=failed) ---'],
    ['two dashes before', '-- TASK 1/3: x (status=failed) ---'],
    ['two dashes after', '--- TASK 1/3: x (status=failed) --'],
    ['no number of tasks', '--- TASK 1: x (status=failed) ---'],
    ['a task it did not start', '--- TASK 4/4: x (status=failed) --- --- TASK 0/4: y (status=error) ---'],
    ['a status that never closes', '--- TASK 1/3: x (status=failed ---'],
    ['a status before its task', '(status=failed) --- TASK 1/3: x ---'],
  ])('reads no task off %s', (_name, text) => { expect(ended(text)).toEqual(none) })

  it('answers for a long text', () => {
    // The read runs on the test's own thread, where only vm can hold it to a limit. The limit is generous: the case
    // asks for an answer, not how fast this computer is.
    const read = (text: string): unknown => runInNewContext('read(text)', { read: ended, text }, { timeout: 5_000 })
    const open = '--- TASK 1/3: x (status=failed '.repeat(4_000)
    expect(read(open)).toEqual(none)
    expect(read(`${open}) ---`)).toEqual(['a failed', 'b completed', 'c completed'])
    expect(read(`---${' '.repeat(60_000)}`)).toEqual(none)
  }, 30_000)
})

describe('hermes sub-agent sessions are not agents of their own', () => {
  const has = (() => { try { execFileSync('sqlite3', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()
  const t = has ? it : it.skip

  t('tells a delegation child (source=subagent) from the CLI session the user sees', async () => {
    // Measured: dispatching 2 sub-agents created sessions with source='subagent' whose hooks fired from
    // the PARENT's pane, so the pane re-bound to them and the parent was `forgotten` mid-turn.
    const dir = mkdtempSync(join(tmpdir(), 'hm-src-'))
    const db = join(dir, 'state.db')
    execFileSync('sqlite3', [db,
      'CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL);' +
      "INSERT INTO sessions VALUES ('20260805_111618_8e3027','subagent');" +
      "INSERT INTO sessions VALUES ('20260805_110520_3e0e44','tool');" +
      "INSERT INTO sessions VALUES ('20260731_161017_999143','cli');" +
      "INSERT INTO sessions VALUES ('20260731_161017_999144','tui');"])
    expect(await isHermesSubagentSession(db, '20260805_111618_8e3027')).toBe(true)
    expect(await isHermesSubagentSession(db, '20260805_110520_3e0e44')).toBe(true)
    expect(await isHermesSubagentSession(db, '20260731_161017_999143')).toBe(false)
    expect(await isHermesSubagentSession(db, '20260731_161017_999144')).toBe(false)
    expect(await isHermesSubagentSession(db, '20260101_000000_abcdef')).toBe(false) // unknown id → not a child
    // …but the caller can tell "no row YET" from "row says cli" — that distinction is what closes the
    // 110ms window in which a child's hook arrives before hermes has written its own sessions row.
    expect(await hermesSessionSource(db, '20260101_000000_abcdef')).toBeNull()
    expect(await hermesSessionSource(db, '20260731_161017_999143')).toBe('cli')
    expect(await isHermesSubagentSession(join(dir, 'nope.db'), '20260805_111618_8e3027')).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  const local = (n: number) => `local-${String(n).padStart(2, '0').repeat(32)}`

  t('reads a Hermes 0.23 local row by the surface that created it, beside the old shapes', async () => {
    // hermes_state_common.py `_source_match_clause`: source='local' is the CLI's or the TUI's when
    // created_source says so; 'unknown' is the placeholder until the creator is stamped.
    const dir = mkdtempSync(join(tmpdir(), 'hm-local-'))
    const db = join(dir, 'state.db')
    const rows: Array<[string, string, string | null]> = [
      ['20260731_161017_999143', 'cli', null], // resumed from before the unified runtime: old id, old label
      [local(1), 'local', 'cli'], [local(2), 'local', 'tui'], [local(3), 'local', 'acp'], [local(4), 'local', 'gui'],
      [local(5), 'local', 'kanban'], [local(6), 'subagent', null], [local(7), 'local', 'unknown'], [local(8), 'local', null],
    ]
    execFileSync('sqlite3', [db, 'CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, created_source TEXT);'
      + rows.map(([id, source, created]) => `INSERT INTO sessions VALUES ('${id}','${source}',${created === null ? 'NULL' : `'${created}'`});`).join('')])
    expect(await hermesSessionSource(db, '20260731_161017_999143')).toBe('cli')
    expect(await hermesSessionSource(db, local(1))).toBe('cli')
    expect(await hermesSessionSource(db, local(2))).toBe('tui')
    for (const n of [1, 2]) expect(await isHermesSubagentSession(db, local(n))).toBe(false)
    for (const n of [3, 4, 5, 6]) expect(await isHermesSubagentSession(db, local(n))).toBe(true)
    // Not stamped yet: the same "ask again shortly" as a row not written yet.
    for (const n of [7, 8, 9]) expect(await hermesSessionSource(db, local(n))).toBeNull()
    rmSync(dir, { recursive: true, force: true })
  })

  t('reads a store without created_source as before: a local row is no pane\'s own', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hm-legacy-'))
    const db = join(dir, 'state.db')
    execFileSync('sqlite3', [db, 'CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL);'
      + `INSERT INTO sessions VALUES ('20260731_161017_999143','cli');INSERT INTO sessions VALUES ('${local(1)}','local');`])
    expect(await hermesSessionSource(db, '20260731_161017_999143')).toBe('cli')
    expect(await hermesSessionSource(db, local(1))).toBe('local')
    expect(await isHermesSubagentSession(db, local(1))).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })
})
