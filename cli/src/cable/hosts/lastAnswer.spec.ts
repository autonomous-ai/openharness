import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inChild } from '../../testing/inChild.js'
import { notAFile } from '../../testing/notAFile.js'
import { readLastAnswer, readTurnOpen, TURN_OPEN_MAX_BYTES } from './lastAnswer.js'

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
  const codexEvent = (type: string) => JSON.stringify({ type: 'event_msg', payload: { type } })
  const write = (name: string, lines: string[]) => {
    const f = join(root, name)
    writeFileSync(f, lines.join('\n') + '\n')
    return f
  }
  const turnOpts = (extra: object = {}) => opts({ maxBytes: TURN_OPEN_MAX_BYTES, ...extra })
  // Records each read, so a refused path shows it was never opened.
  const recording = () => {
    const reads: string[] = []
    const tail = async (p: string) => {
      reads.push(p)
      return { lines: [claudePrompt('go')] }
    }
    return { reads, tail }
  }

  it('reads at most 4 MiB, Codex\'s own busy window', () => {
    expect(TURN_OPEN_MAX_BYTES).toBe(4 * 1024 * 1024)
  })

  it('an open Claude Code turn inside the root: true', async () => {
    expect(await readTurnOpen('claude', write('s.jsonl', [claudePrompt('do a long thing')]), turnOpts())).toBe(true)
  })

  it('an interrupted one: false', async () => {
    const f = write('s.jsonl', [claudePrompt('do a long thing'), claudePrompt('[Request interrupted by user]')])
    expect(await readTurnOpen('claude', f, turnOpts())).toBe(false)
  })

  it('an open and an aborted Codex turn: true and false', async () => {
    expect(await readTurnOpen('codex', write('open.jsonl', [codexEvent('task_started')]), turnOpts())).toBe(true)
    const aborted = write('aborted.jsonl', [codexEvent('task_started'), codexEvent('turn_aborted')])
    expect(await readTurnOpen('codex', aborted, turnOpts())).toBe(false)
  })

  it('a tail with no mark: true', async () => {
    const f = write('s.jsonl', [JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'mid-way' }] } })])
    expect(await readTurnOpen('claude', f, turnOpts())).toBe(true)
    expect(await readTurnOpen('codex', write('r.jsonl', [codexEvent('agent_message')]), turnOpts())).toBe(true)
  })

  // Each doubt says why it could not tell, so the source can say it in fixed words; none is a stop.
  it('a path outside the roots, and a link out of them: outside, nothing read', async () => {
    const f = join(outside, 's.jsonl')
    writeFileSync(f, claudePrompt('go') + '\n')
    symlinkSync(f, join(root, 'link.jsonl'))
    const { reads, tail } = recording()
    expect(await readTurnOpen('claude', f, turnOpts({ tail }))).toBe('outside')
    expect(await readTurnOpen('claude', join(root, 'link.jsonl'), turnOpts({ tail }))).toBe('outside')
    expect(reads).toEqual([])
  })

  it('a read that stalls past the deadline: late', async () => {
    const f = write('s.jsonl', [claudePrompt('go')])
    const never = () => new Promise<{ lines: string[] }>(() => {})
    const t0 = Date.now()
    expect(await readTurnOpen('claude', f, turnOpts({ deadlineMs: 30, tail: never }))).toBe('late')
    expect(Date.now() - t0).toBeLessThan(500)
  })

  it('a missing file, and a read that fails: unread', async () => {
    expect(await readTurnOpen('claude', join(root, 'none.jsonl'), turnOpts())).toBe('unread')
    const failing = async (): Promise<{ lines: string[] }> => { throw new Error('EIO') }
    expect(await readTurnOpen('claude', write('s.jsonl', [claudePrompt('go')]), turnOpts({ tail: failing }))).toBe('unread')
  })
})
