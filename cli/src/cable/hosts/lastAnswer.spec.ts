import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inChild } from '../../testing/inChild.js'
import { scanRecordsBackward } from '../../lib/transcriptTail.js'
import { notAFile } from '../../testing/notAFile.js'
import { QUOTA_CASES } from '../__fixtures__/quotaStops.js'
import { readCodexFailure, readLastAnswer, readTurnOpen, TURN_OPEN_MAX_BYTES } from './lastAnswer.js'

let dir: string
let root: string
let outside: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lastanswer-'))
  root = join(dir, 'projects')
  outside = join(dir, 'outside')
  mkdirSync(root)
  mkdirSync(outside)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const claudeLines = (answer: string) => [
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi there' } }),
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: answer }] } }),
].join('\n') + '\n'

const cursorLines = (answer: string) => [
  JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: 'hi there' }] } }),
  JSON.stringify({ role: 'assistant', message: { content: [{ type: 'text', text: answer }] } }),
].join('\n') + '\n'

const opts = (extra: object = {}) => ({ roots: [root], maxBytes: 262144, deadlineMs: 1000, ...extra })

describe('readLastAnswer', () => {
  it('reads the last claude answer inside a root', async () => {
    const f = join(root, 's.jsonl')
    writeFileSync(f, claudeLines('All done.'))
    expect(await readLastAnswer('claude', f, opts())).toBe('All done.')
  })

  it('reads the last codex answer', async () => {
    const f = join(root, 'r.jsonl')
    writeFileSync(f, [
      JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'go' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', phase: 'final_answer', message: 'Shipped.' } }),
    ].join('\n') + '\n')
    expect(await readLastAnswer('codex', f, opts())).toBe('Shipped.')
  })

  it('reads the last cursor answer inside a root', async () => {
    const f = join(root, 'p', 'agent-transcripts', 'id', 'id.jsonl')
    mkdirSync(join(root, 'p', 'agent-transcripts', 'id'), { recursive: true })
    writeFileSync(f, cursorLines('Renamed it.'))
    expect(await readLastAnswer('cursor', f, opts())).toBe('Renamed it.')
  })

  it('refuses a cursor transcript outside the roots', async () => {
    const f = join(outside, 'id.jsonl')
    writeFileSync(f, cursorLines('secret'))
    expect(await readLastAnswer('cursor', f, opts())).toBeUndefined()
  })

  it('refuses a transcript path that resolves outside the engine roots', async () => {
    const f = join(outside, 's.jsonl')
    writeFileSync(f, claudeLines('secret'))
    expect(await readLastAnswer('claude', f, opts())).toBeUndefined()
    expect(await readLastAnswer('claude', join(root, '..', 'outside', 's.jsonl'), opts())).toBeUndefined()
    symlinkSync(f, join(root, 'link.jsonl'))
    expect(await readLastAnswer('claude', join(root, 'link.jsonl'), opts())).toBeUndefined()
    symlinkSync(outside, join(root, 'dirlink'))
    expect(await readLastAnswer('claude', join(root, 'dirlink', 's.jsonl'), opts())).toBeUndefined()
  })

  it('refuses the root itself and a missing file', async () => {
    expect(await readLastAnswer('claude', root, opts())).toBeUndefined()
    expect(await readLastAnswer('claude', join(root, 'none.jsonl'), opts())).toBeUndefined()
  })

  // The deadline is past the bound: the answer is the read's own.
  it.skipIf(process.platform === 'win32')('a transcript that is not a regular file has no answer', () => {
    const other = join(root, 'o.jsonl')
    notAFile(other)
    const run = inChild(`const { readLastAnswer } = await src('cable/hosts/lastAnswer.ts')
      say({ answer: await within(() => readLastAnswer('claude', args[1], { roots: [args[0]], maxBytes: 4096, deadlineMs: 10_000 })) })`, [root, other])
    expect(run).toMatchObject({ ended: true, said: { answer: {} } })
  })

  // On POSIX each names the answer's file: with none, it was not asked for.
  it.skipIf(process.platform === 'win32')('on Windows a transcript that is a device or a stream by its name has no answer, and one on a share has', async () => {
    const f = join(root, 's.jsonl'), stream = join(root, 'of:stream', 's.jsonl')
    mkdirSync(join(root, 'of:stream'))
    for (const path of [f, stream]) writeFileSync(path, claudeLines('All done.'))
    const answers = (platform: NodeJS.Platform) =>
      Promise.all([f, `/${f}`, `//.${f}`, stream].map((path) => readLastAnswer('claude', path, opts({ platform }))))
    expect(await answers('linux')).toEqual(['All done.', 'All done.', 'All done.', 'All done.'])
    expect(await answers('win32')).toEqual(['All done.', 'All done.', undefined, undefined])
  })

  it('gives up after the deadline and clears its timer', async () => {
    const f = join(root, 's.jsonl')
    writeFileSync(f, claudeLines('late'))
    const t0 = Date.now()
    const never = () => new Promise<{ lines: string[] }>(() => {})
    expect(await readLastAnswer('claude', f, opts({ deadlineMs: 30, tail: never }))).toBeUndefined()
    expect(Date.now() - t0).toBeLessThan(500)
  })

  it('reads at most 256 KB from the end', async () => {
    const f = join(root, 'big.jsonl')
    const filler = JSON.stringify({ type: 'user', message: { role: 'user', content: 'x'.repeat(1000) } }) + '\n'
    // The first line is an old answer; the filler after it pushes it past the cap.
    writeFileSync(f, claudeLines('old answer') + filler.repeat(400))
    const seen: number[] = []
    const spy = async (p: string, max: number) => {
      seen.push(max)
      const { tailFileCapped } = await import('../../lib/transcriptTail.js')
      return tailFileCapped(p, max)
    }
    expect(await readLastAnswer('claude', f, opts({ tail: spy }))).toBeUndefined()
    expect(seen).toEqual([262144])
  })
})

// The devices' final read of a transcript whose engine died: did its last turn end (#5545)?
describe('readTurnOpen', () => {
  const claudePrompt = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
  const claudeAnswer = (text: string) =>
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
  const codexEvent = (type: string) => JSON.stringify({ type: 'event_msg', payload: { type } })
  const write = (name: string, lines: string[]) => {
    const f = join(root, name)
    writeFileSync(f, lines.join('\n') + '\n')
    return f
  }
  const turnOpts = (extra: object = {}) => opts({ maxBytes: TURN_OPEN_MAX_BYTES, ...extra })
  // Records each walk, so a refused path shows it was never opened.
  const recording = () => {
    const reads: string[] = []
    const walk: typeof scanRecordsBackward = async (p) => {
      reads.push(p)
      return true
    }
    return { reads, walk }
  }

  it('reads at most 4 MiB from the end, Codex\'s own busy window: a mark past it is not read', async () => {
    // The interrupt that ended the turn, then more than 4 MiB of answers with no mark.
    const filler = claudeAnswer('x'.repeat(1000))
    const f = write('big.jsonl', [claudePrompt('go'), claudePrompt('[Request interrupted by user]'),
      ...Array<string>(Math.ceil(TURN_OPEN_MAX_BYTES / filler.length) + 1).fill(filler)])
    const seen: (number | undefined)[] = []
    const walk: typeof scanRecordsBackward = (path, end, visit, maxRecordBytes, passed) => {
      seen.push(maxRecordBytes)
      return scanRecordsBackward(path, end, visit, maxRecordBytes, passed)
    }
    expect(await readTurnOpen('claude', f, turnOpts({ walk }))).toBe(true)
    expect(seen).toEqual([4 * 1024 * 1024])
  })

  it('an open Claude Code turn inside the root: true', async () => {
    expect(await readTurnOpen('claude', write('s.jsonl', [claudePrompt('do a long thing')]), turnOpts())).toBe(true)
  })

  it('an interrupted one: false', async () => {
    const f = write('s.jsonl', [claudePrompt('do a long thing'), claudePrompt('[Request interrupted by user]')])
    expect(await readTurnOpen('claude', f, turnOpts())).toBe(false)
  })

  it('the newest mark is the word: a prompt after an interrupt is open again, a /compact or a !command after it says nothing', async () => {
    const again = write('again.jsonl', [claudePrompt('first'), claudePrompt('[Request interrupted by user]'), claudePrompt('second')])
    expect(await readTurnOpen('claude', again, turnOpts())).toBe(true)
    const bash = claudePrompt('<bash-input>ls</bash-input><bash-stdout>a.txt</bash-stdout>')
    const ended = write('ended.jsonl', [claudePrompt('go'), claudePrompt('[Request interrupted by user]'), claudePrompt('/compact'), bash])
    expect(await readTurnOpen('claude', ended, turnOpts())).toBe(false)
  })

  it('an open and an aborted Codex turn: true and false', async () => {
    expect(await readTurnOpen('codex', write('open.jsonl', [codexEvent('task_started')]), turnOpts())).toBe(true)
    const aborted = write('aborted.jsonl', [codexEvent('task_started'), codexEvent('turn_aborted')])
    expect(await readTurnOpen('codex', aborted, turnOpts())).toBe(false)
  })

  it('Codex\'s newest task boundary is the word: a task started after one completed is open, an abort and then a message over', async () => {
    const again = write('again.jsonl', [codexEvent('task_started'), codexEvent('task_complete'), codexEvent('task_started')])
    expect(await readTurnOpen('codex', again, turnOpts())).toBe(true)
    const aborted = write('aborted.jsonl', [codexEvent('task_started'), codexEvent('turn_aborted'), codexEvent('agent_message')])
    expect(await readTurnOpen('codex', aborted, turnOpts())).toBe(false)
  })

  it('a tail with no mark: true', async () => {
    const f = write('s.jsonl', [claudeAnswer('mid-way')])
    expect(await readTurnOpen('claude', f, turnOpts())).toBe(true)
    expect(await readTurnOpen('codex', write('r.jsonl', [codexEvent('agent_message')]), turnOpts())).toBe(true)
  })

  it('reads back from the end only to the newest mark', async () => {
    const f = write('s.jsonl', [claudePrompt('old'), ...Array(5).fill(claudeAnswer('before')), claudePrompt('go'),
      ...Array(3).fill(claudeAnswer('mid-way'))])
    const judged: boolean[] = []
    const walk: typeof scanRecordsBackward = (path, end, visit, ...rest) =>
      scanRecordsBackward(path, end, (record, offset) => {
        const stop = visit(record, offset) === true
        judged.push(stop)
        return stop
      }, ...rest)
    expect(await readTurnOpen('claude', f, turnOpts({ walk }))).toBe(true)
    // The three answers after the prompt, then the prompt, which ends the walk.
    expect(judged).toEqual([false, false, false, true])
  })

  // Each doubt says why it could not tell, so the source can say it in fixed words; none is a stop.
  it('a path outside the roots, and a link out of them: outside, nothing read', async () => {
    const f = join(outside, 's.jsonl')
    writeFileSync(f, claudePrompt('go') + '\n')
    symlinkSync(f, join(root, 'link.jsonl'))
    const { reads, walk } = recording()
    expect(await readTurnOpen('claude', f, turnOpts({ walk }))).toBe('outside')
    expect(await readTurnOpen('claude', join(root, 'link.jsonl'), turnOpts({ walk }))).toBe('outside')
    expect(reads).toEqual([])
  })

  it('a read that stalls past the deadline: late', async () => {
    const f = write('s.jsonl', [claudePrompt('go')])
    const never = () => new Promise<boolean>(() => {})
    const t0 = Date.now()
    expect(await readTurnOpen('claude', f, turnOpts({ deadlineMs: 30, walk: never }))).toBe('late')
    expect(Date.now() - t0).toBeLessThan(500)
  })

  // So the next stop's read never runs beside one given up on.
  it('a walk past the deadline: late, and the walk ends at its next record', async () => {
    const f = write('s.jsonl', [claudeAnswer('mid-way')])
    let ended!: (stopped: boolean) => void
    const stopped = new Promise<boolean>((resolve) => { ended = resolve })
    const walk: typeof scanRecordsBackward = async (_path, end, visit) => {
      // One record, then a wait past the deadline, as a slow share gives.
      const first = visit(Buffer.from(claudeAnswer('mid-way')), end - 1) === true
      await new Promise((resolve) => setTimeout(resolve, 60))
      ended(!first && visit(Buffer.from(claudeAnswer('mid-way')), end - 2) === true)
      return true
    }
    expect(await readTurnOpen('claude', f, turnOpts({ deadlineMs: 30, walk }))).toBe('late')
    expect(await stopped).toBe(true)
  })

  it('a missing file, a read that fails, and a file that shrank under the walk: unread', async () => {
    expect(await readTurnOpen('claude', join(root, 'none.jsonl'), turnOpts())).toBe('unread')
    const f = write('s.jsonl', [claudePrompt('go')])
    const failing = async (): Promise<boolean> => { throw new Error('EIO') }
    expect(await readTurnOpen('claude', f, turnOpts({ walk: failing }))).toBe('unread')
    expect(await readTurnOpen('claude', f, turnOpts({ walk: async () => false }))).toBe('unread')
  })
})

// The observed source's read of an outside Codex turn its owner reads over: did it end on an error (#5547)?
describe('readCodexFailure', () => {
  const CAPACITY = QUOTA_CASES.find((c) => c.row === 'Codex selected model at capacity')!.text
  const USAGE = QUOTA_CASES.find((c) => c.row === 'Codex no time')!.text
  const event = (type: string, extra: object = {}) => JSON.stringify({ type: 'event_msg', payload: { type, ...extra } })
  // A failed end as Codex 0.175 writes it: no answer, the error's words and its kind.
  const failed = (message: string, kind: string) =>
    event('task_complete', { last_agent_message: null, error: { message, codex_error_info: kind } })
  const done = event('task_complete', { last_agent_message: 'Shipped.' })
  const write = (name: string, lines: string[]) => {
    const f = join(root, name)
    writeFileSync(f, lines.join('\n') + '\n')
    return f
  }
  const failureOpts = (extra: object = {}) => opts({ maxBytes: TURN_OPEN_MAX_BYTES, ...extra })
  /** Where the record after [lines] starts in the file write() makes. */
  const offsetAfter = (lines: string[]) => Buffer.byteLength(lines.map((line) => `${line}\n`).join(''))

  it.each([
    ['capacity', CAPACITY, 'server_overloaded'],
    ['a usage limit', USAGE, 'usage_limit_exceeded'],
  ])('a turn that ended on %s: its message, its turn its record\'s offset when it names none', async (_name, message, kind) => {
    const f = write('r.jsonl', [event('task_started'), failed(message, kind), event('token_count')])
    expect(await readCodexFailure(f, failureOpts())).toEqual({ failure: message, turn: offsetAfter([event('task_started')]) })
  })

  // Codex 0.145 and later name the turn on its task_complete (normalizer.ts codexTaskError): the observed source tells
  // each failed turn once by it (#5547).
  it('a failed end that names its turn: that turn id', async () => {
    const named = event('task_complete', { turn_id: 'turn-7', last_agent_message: null, error: { message: CAPACITY } })
    const f = write('r.jsonl', [event('task_started'), named])
    expect(await readCodexFailure(f, failureOpts())).toEqual({ failure: CAPACITY, turn: 'turn-7' })
  })

  // Its words come tagged, so a failure whose words are a doubt's word is still that failure.
  it.each(['outside', 'unread', 'late'])('a turn that ended on the words %s: those words', async (message) => {
    const f = write('r.jsonl', [event('task_started'), failed(message, 'other')])
    expect(await readCodexFailure(f, failureOpts())).toEqual({ failure: message, turn: offsetAfter([event('task_started')]) })
  })

  it('a clean end, an abort, and a new turn\'s start after a failure: null', async () => {
    const clean = write('clean.jsonl', [event('task_started'), done, event('token_count')])
    const aborted = write('aborted.jsonl', [event('task_started'), event('turn_aborted')])
    const again = write('again.jsonl', [event('task_started'), failed(CAPACITY, 'server_overloaded'), event('task_started')])
    expect(await readCodexFailure(clean, failureOpts())).toBeNull()
    expect(await readCodexFailure(aborted, failureOpts())).toBeNull()
    expect(await readCodexFailure(again, failureOpts())).toBeNull()
  })

  it('an earlier turn\'s failure under a clean end: null', async () => {
    const f = write('r.jsonl', [event('task_started'), failed(USAGE, 'usage_limit_exceeded'), event('task_started'), done])
    expect(await readCodexFailure(f, failureOpts())).toBeNull()
  })

  it('a failure past the bound: null', async () => {
    const filler = event('agent_message', { message: 'x'.repeat(1000) })
    const f = write('r.jsonl', [event('task_started'), failed(CAPACITY, 'server_overloaded'), ...Array<string>(8).fill(filler)])
    expect(await readCodexFailure(f, failureOpts({ maxBytes: 4096 }))).toBeNull()
  })

  it('outside the roots, past the deadline, a missing file: outside, late, unread', async () => {
    const out = join(outside, 'r.jsonl')
    writeFileSync(out, failed(CAPACITY, 'server_overloaded') + '\n')
    expect(await readCodexFailure(out, failureOpts())).toBe('outside')
    const f = write('r.jsonl', [failed(CAPACITY, 'server_overloaded')])
    const never = () => new Promise<boolean>(() => {})
    expect(await readCodexFailure(f, failureOpts({ deadlineMs: 30, walk: never }))).toBe('late')
    expect(await readCodexFailure(join(root, 'none.jsonl'), failureOpts())).toBe('unread')
    // A file that shrank under the walk mixes two versions of it.
    expect(await readCodexFailure(f, failureOpts({ walk: async () => false }))).toBe('unread')
  })
})
