/**
 * Codex's restart read (#6038): the launch words a thread's own rollout gives its restart. The fixtures are cut from the
 * kit's real 0.180.0 rollouts on the stubs (made-up text, ids and paths); the records the tests add are copies of theirs,
 * so every field is one Codex writes.
 */
import { mkdtempSync, readFileSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { boundaryChanged } from '../../lib/transcriptBoundary.js'
import { scanRecordsBackward } from '../../lib/transcriptTail.js'
import { READ_BYTES, RECORD_BYTES } from '../worker/restartProtocol.js'
import { codexRestartArgs } from './restartProfile.js'

type Rec = Record<string, any>
/** The thread of turns, picks and null-effort, the parent of subagent-parent, and the subagent that parent spawned. */
const SID = '0000c0de-6038-4000-8000-000000000001'
const PARENT = '0000c0de-6038-4000-8000-00000000000f'
const CHILD = '0000c0de-6038-4000-8000-00000000001b'

const fixture = (name: string): Rec[] => readFileSync(new URL(`./__fixtures__/restart-${name}-0.180.0.jsonl`, import.meta.url), 'utf8')
  .split('\n').filter(Boolean).map((line) => JSON.parse(line))
const TURNS = fixture('turns'), PICKS = fixture('pick-after-turn'), NULL_EFFORT = fixture('null-effort')
const SPAWNED = fixture('subagent-parent')

const isSettings = (r: Rec) => r.type === 'event_msg' && r.payload?.type === 'thread_settings_applied'
const CONTEXT = TURNS.find((r) => r.type === 'turn_context')!
const SETTINGS = TURNS.find(isSettings)!
/** A copy of the real turn_context with [change] made to its payload. */
const context = (change: (payload: Rec) => void): Rec => { const copy = structuredClone(CONTEXT); change(copy.payload); return copy }
const contextAt = (model: string, effort: string | null): Rec => context((p) => { p.model = model; p.effort = effort })
/** A copy of the real thread_settings_applied with [change] made to its settings. */
const settings = (change: (settings: Rec) => void, thread = SID): Rec => {
  const copy = structuredClone(SETTINGS)
  copy.payload.thread_id = thread
  change(copy.payload.thread_settings)
  return copy
}
const settingsAt = (model: string, effort: string | null, thread = SID): Rec =>
  settings((s) => { s.model = model; s.reasoning_effort = effort }, thread)
const args = (model: string, effort?: string) => ({
  args: ['-m', model, ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : [])], rule: 'thread' })

let dir: string | undefined
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
  vi.restoreAllMocks()
})
const lines = (records: Rec[], end = '\n') => records.map((r) => JSON.stringify(r)).join(end) + end
const fileOf = (content: Rec[] | string, sessionId = SID): string => {
  dir ??= mkdtempSync(join(tmpdir(), 'codex-restart-'))
  const path = join(dir, `rollout-2026-12-23T10-23-17-${sessionId}.jsonl`)
  writeFileSync(path, typeof content === 'string' ? content : records(content))
  return path
}
const records = (content: Rec[]) => content.length ? lines(content) : ''
const askOf = (content: Rec[] | string, sessionId = SID) =>
  ({ sessionId, transcriptPath: fileOf(content, sessionId), cliVersion: '0.180.0', launchMode: false })
const read = (content: Rec[] | string, sessionId = SID) => codexRestartArgs(askOf(content, sessionId), performance.now() + 10_000)

describe('what a Codex thread runs now, as its restart\'s launch words (#6038)', () => {
  it('the later of the last turn_context and the last thread_settings_applied, both orders', async () => {
    // A turn: its turn_context, then its thread_settings_applied, both at xhigh.
    expect(await read(TURNS)).toEqual(args('gpt-6-luna', 'xhigh'))
    // Picks after the turn, the last after a resume with no turn: the newest pick.
    expect(await read(PICKS)).toEqual(args('gpt-6-luna', 'low'))
    // The picker's default writes two, a model and then its effort: the second.
    expect(await read(PICKS.slice(0, PICKS.findIndex((r) => r.ordinal === 20) + 1))).toEqual(args('gpt-5.6-terra', 'high'))
    // A turn after the picks: its turn_context.
    expect(await read([...PICKS, contextAt('gpt-5.6-terra', 'medium')])).toEqual(args('gpt-5.6-terra', 'medium'))
    // The turn's own thread_settings_applied before its turn_context.
    expect(await read([...TURNS.filter((r) => r !== SETTINGS && r.type !== 'turn_context'), CONTEXT, settingsAt('gpt-5.5', 'high')]))
      .toEqual(args('gpt-5.5', 'high'))
  })

  it('0.180\'s effort and the older reasoning_effort', async () => {
    expect(await read([...TURNS, contextAt('gpt-5.5', 'medium')])).toEqual(args('gpt-5.5', 'medium'))
    const older = context((p) => { p.model = 'gpt-5.5'; delete p.effort; p.reasoning_effort = 'high' })
    expect(await read([...TURNS, older])).toEqual(args('gpt-5.5', 'high'))
  })

  it('a null effort passes -m alone', async () => {
    expect(await read(NULL_EFFORT)).toEqual(args('gpt-6-luna'))
    // Codex leaves the field out for the model's own default.
    expect(await read([...TURNS, context((p) => { p.model = 'gpt-5.5'; delete p.effort })])).toEqual(args('gpt-5.5'))
    expect(await read([...TURNS, settingsAt('gpt-5.5', null)])).toEqual(args('gpt-5.5'))
  })

  it('a thread_settings_applied of another thread doesn\'t count', async () => {
    // A parent that spawned a subagent: its own thread, whose last line is the spawn's end.
    expect(await read(SPAWNED, PARENT)).toEqual(args('gpt-6-luna', 'high'))
    expect(await read([...SPAWNED, settingsAt('gpt-5.5', 'low', CHILD)], PARENT)).toEqual(args('gpt-6-luna', 'high'))
    expect(await read([...TURNS, settings((s) => { s.reasoning_effort = 'low' }, PARENT)])).toEqual(args('gpt-6-luna', 'xhigh'))
    const unnamed = settingsAt('gpt-5.5', 'low')
    delete unnamed.payload.thread_id
    expect(await read([...TURNS, unnamed])).toEqual(args('gpt-6-luna', 'xhigh'))
  })

  it('an unknown effort or a model of another shape: it reads further back', async () => {
    expect(await read([...TURNS, contextAt('gpt-5.5', 'turbo')])).toEqual(args('gpt-6-luna', 'xhigh'))
    expect(await read([...TURNS, contextAt('gpt-5.5', 'auto')])).toEqual(args('gpt-6-luna', 'xhigh'))
    expect(await read([...TURNS, contextAt('gpt-5.5', 'HIGH')])).toEqual(args('gpt-6-luna', 'xhigh'))
    expect(await read([...TURNS, settingsAt('a$b', 'low')])).toEqual(args('gpt-6-luna', 'xhigh'))
    expect(await read([...TURNS, settingsAt('', 'low')])).toEqual(args('gpt-6-luna', 'xhigh'))
    expect(await read([...TURNS, context((p) => { delete p.model })])).toEqual(args('gpt-6-luna', 'xhigh'))
    // A settings record that names no effort says nothing of it.
    expect(await read([...TURNS, settings((s) => { s.model = 'gpt-5.5'; delete s.reasoning_effort })])).toEqual(args('gpt-6-luna', 'xhigh'))
  })

  it('no rollout or no turn: null', async () => {
    expect(await read(TURNS.slice(0, TURNS.indexOf(CONTEXT)))).toBeNull()
    expect(await read([...TURNS.slice(0, TURNS.indexOf(CONTEXT)), contextAt('gpt-5.5', 'turbo')])).toBeNull()
    expect(await read('')).toBeNull()
    const ask = askOf(TURNS)
    expect(await codexRestartArgs({ ...ask, transcriptPath: join(dir!, 'gone.jsonl') }, performance.now() + 10_000)).toBeNull()
    expect(await codexRestartArgs({ ...ask, transcriptPath: dir! }, performance.now() + 10_000)).toBeNull()
  })

  it('passes over a half-written last line', async () => {
    const half = JSON.stringify(settingsAt('gpt-5.5', 'low')).slice(0, -40)
    expect(await read(lines(TURNS) + half)).toEqual(args('gpt-6-luna', 'xhigh'))
    // And Windows' line ends.
    expect(await read(lines(PICKS, '\r\n'))).toEqual(args('gpt-6-luna', 'low'))
  })

  it('answers nothing when the file was replaced or shrank under the walk', async () => {
    const ask = askOf(PICKS)
    const until = performance.now() + 10_000
    expect(await codexRestartArgs(ask, until, async () => false)).toBeNull()
    // A walk that met a record, then found the file shrunk.
    expect(await codexRestartArgs(ask, until, async (_path, _end, visit) => { visit(Buffer.from(JSON.stringify(CONTEXT)), 0); return false }))
      .toBeNull()
    expect(await codexRestartArgs(ask, until, async () => { throw boundaryChanged() })).toBeNull()
    const other = join(dir!, 'other.jsonl')
    writeFileSync(other, lines(PICKS))
    const replaced: typeof scanRecordsBackward = (path, ...rest) => { renameSync(other, path); return scanRecordsBackward(path, ...rest) }
    expect(await codexRestartArgs(ask, until, replaced)).toBeNull()
    const shrunk: typeof scanRecordsBackward = (path, ...rest) => { truncateSync(path, 100); return scanRecordsBackward(path, ...rest) }
    expect(await codexRestartArgs(askOf(PICKS), until, shrunk)).toBeNull()
  })

  it('reads only the newest READ_BYTES', async () => {
    const ask = askOf(TURNS)
    const size = READ_BYTES + 4 * 1024 * 1024
    truncateSync(ask.transcriptPath, size)
    const line = (r: Rec) => Buffer.from(JSON.stringify(r))
    let walked: { end: number; max?: number } | undefined
    const walkOf = (inside: Rec[]): typeof scanRecordsBackward => async (_path, end, visit, max) => {
      walked = { end, max }
      const at: Array<[Rec, number]> = [...inside.map((r, n): [Rec, number] => [r, size - 100 * (n + 1)]),
        [settingsAt('gpt-5.5', 'low'), size - READ_BYTES - 10], [CONTEXT, size - READ_BYTES - 20]]
      for (const [r, offset] of at) if (visit(line(r), offset)) return true
      return true
    }
    expect(await codexRestartArgs(ask, performance.now() + 10_000, walkOf([TURNS[TURNS.length - 1]]))).toBeNull()
    expect(walked).toEqual({ end: size, max: RECORD_BYTES })
    expect(await codexRestartArgs(ask, performance.now() + 10_000, walkOf([contextAt('gpt-5.5', 'medium')]))).toEqual(args('gpt-5.5', 'medium'))
  })

  it('passes over a record over 1 MiB unread', async () => {
    const big = context((p) => { p.model = 'gpt-5.5'; p.cwd = '/tmp/box/' + 'x'.repeat(RECORD_BYTES) })
    expect(await read([...TURNS, big])).toEqual(args('gpt-6-luna', 'xhigh'))
  })

  it('stops at its time and answers null', async () => {
    expect(await codexRestartArgs(askOf(PICKS), performance.now() - 1)).toBeNull()
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const walk: typeof scanRecordsBackward = async (path, end, visit, ...rest) =>
      scanRecordsBackward(path, end, (record, offset) => { now += 1_000; return visit(record, offset) }, ...rest)
    // The turn_context is the 8th line from the end: the time is up at the 4th.
    expect(await codexRestartArgs(askOf(TURNS.filter((r) => r !== SETTINGS)), 5_000, walk)).toBeNull()
  })

  it('holds its time and its bound over records over 1 MiB too, which it passes over unread', async () => {
    // Eight records over 1 MiB after the thread's turns: with its time up, the walk stops at the first.
    const big = `${JSON.stringify({ type: 'response_item', payload: { type: 'message', text: 'x'.repeat(RECORD_BYTES) } })}\n`
    const ask = askOf(lines(TURNS) + big.repeat(8))
    let passedOver = 0
    const walk: typeof scanRecordsBackward = (path, end, visit, max, passed, file) =>
      scanRecordsBackward(path, end, visit, max, (offset) => { passedOver++; return passed?.(offset) }, file)
    expect(await codexRestartArgs(ask, performance.now() - 1, walk)).toBeNull()
    expect(passedOver).toBe(1)
    passedOver = 0
    expect(await codexRestartArgs(ask, performance.now() + 10_000, walk)).toEqual(args('gpt-6-luna', 'xhigh'))
    expect(passedOver).toBe(8)
    // One that starts past READ_BYTES from the end stops the walk, nor is any older one met.
    const size = READ_BYTES + 4 * 1024 * 1024
    truncateSync(ask.transcriptPath, size)
    const offsets = [size - 2 * RECORD_BYTES, size - READ_BYTES - 10, size - READ_BYTES - 2 * RECORD_BYTES]
    let met = 0
    const over: typeof scanRecordsBackward = async (_path, _end, _visit, _max, passed) => {
      for (const offset of offsets) { met++; if (passed?.(offset) === true) return true }
      return true
    }
    expect(await codexRestartArgs(ask, performance.now() + 10_000, over)).toBeNull()
    expect(met).toBe(2)
  })

  it('parses only turn_context and thread_settings_applied lines', async () => {
    const parse = vi.spyOn(JSON, 'parse')
    expect(await read([...TURNS.slice(0, TURNS.indexOf(CONTEXT) + 1), ...TURNS.slice(TURNS.indexOf(CONTEXT) + 2)]))
      .toEqual(args('gpt-6-luna', 'xhigh'))
    const parsed = parse.mock.calls.map(([text]) => String(text))
    expect(parsed.length).toBeGreaterThan(0)
    expect(parsed.filter((text) => !text.includes('"type":"turn_context"') && !text.includes('"type":"thread_settings_applied"'))).toEqual([])
  })
})

describe.runIf(process.env.RUN_PERF === '1')('the walk\'s time, warm (#6038)', () => {
  /** A file of [bytes] from the kit's lines with its turn_context and settings left out: no record, so the walk goes to
   *  its bound. */
  const filler = (bytes: number): string => {
    const block = lines(PICKS.filter((r) => r.type !== 'turn_context' && !isSettings(r) && r.type !== 'session_meta'))
    // Cut at the last whole line: a `[^\n]*$` replace on 256 MiB of multi-KB lines ran for minutes.
    const whole = block.repeat(Math.ceil(bytes / Buffer.byteLength(block)))
    return whole.slice(0, whole.lastIndexOf('\n', bytes - 1) + 1)
  }
  const time = async (paths: string[]): Promise<number> => {
    const start = performance.now()
    await Promise.all(paths.map((path) => codexRestartArgs({ sessionId: SID, transcriptPath: path, cliVersion: '0.180.0', launchMode: false }, performance.now() + 60_000)))
    return Math.round(performance.now() - start)
  }

  it('100 MB, 256 MiB, READ_BYTES, and four READ_BYTES at once', async () => {
    dir = mkdtempSync(join(tmpdir(), 'codex-restart-perf-'))
    const small = join(dir, 'small.jsonl'), huge = join(dir, 'huge.jsonl')
    const bound = [0, 1, 2, 3].map((n) => join(dir!, `bound-${n}.jsonl`))
    writeFileSync(small, filler(100_000_000))
    writeFileSync(huge, filler(256 * 1024 * 1024))
    const at = filler(READ_BYTES)
    for (const path of bound) writeFileSync(path, at)
    await time([small, huge, ...bound])
    for (let run = 1; run <= 3; run++) {
      const numbers = { '100 MB': await time([small]), '256 MiB': await time([huge]), [`${READ_BYTES / 1024 / 1024} MiB`]: await time([bound[0]]),
        [`four ${READ_BYTES / 1024 / 1024} MiB`]: await time(bound) }
      console.log(`codex restart read, warm, run ${run}, ms:`, JSON.stringify(numbers))
    }
  }, 300_000)
})
