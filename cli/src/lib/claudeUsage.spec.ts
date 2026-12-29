/**
 * An account's usage as its own Claude Code says it (`claude -p /usage`), with no turn. The real Claude Code is never run:
 * the texts are the shape of real answers (Claude Code 2.1.353, 21 December 2026), with other numbers and no email.
 */
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineProcess, EngineStart } from './engineProcess.js'
import { parseClaudeUsage, readClaudeUsage, resetClaudeUsageForTests } from './claudeUsage.js'

const SUBSCRIPTION = 'You are currently using your subscription to power your Claude Code usage\n\n'
/** A 5-hour window running. */
const RUNNING = SUBSCRIPTION
  + 'Current session: 23% used · 2h 10m of 5h · resets Dec 21 at 3:40pm (Asia/Saigon)\n'
  + 'Current week (all models): 48% used · day 4 of 7 · resets Dec 25 at 9am (Asia/Saigon)\n'
  + 'Current week (Fable): 3% used · resets Dec 25 at 9am (Asia/Saigon)\n\n'
  + 'What\'s contributing to your usage?\n'
/** No 5-hour window open: no session line at all. */
const NO_SESSION = SUBSCRIPTION
  + 'Current week (all models): 57% used · day 2 of 7 · resets Dec 27 at 12am (Asia/Saigon)\n'
  + 'Current week (Fable): 0% used · resets Dec 27 at 12am (Asia/Saigon)\n'
/** At its weekly limit. */
const AT_LIMIT = SUBSCRIPTION
  + 'Current week (all models): 100% used · day 6 of 7 · resets Dec 23 at 6pm (Asia/Saigon)\n'
  + 'Current week (Fable): 4% used · resets Dec 23 at 6pm (Asia/Saigon)\n'
/** Signed out, or on an API key: /usage answers with the session's cost (tried on 2.1.353 in an empty folder). */
const COST = 'Estimated cost:        $0.0000\nTotal duration (API):  0s\nTotal duration (wall): 0s\n'
  + 'Total code changes:    0 lines added, 0 lines removed\nUsage:                 0 input, 0 output, 0 cache read, 0 cache write'

const NOW = Date.parse('2026-12-21T05:00:00Z') // 12:00 in Saigon
const s = (iso: string) => Date.parse(iso) / 1000

describe('what /usage says', () => {
  it('a running 5-hour window and the week, each with its reset in its own time zone', () => {
    expect(parseClaudeUsage(RUNNING, NOW)).toEqual({
      at: NOW,
      five_hour: { used_percentage: 23, resets_at: s('2026-12-21T08:40:00Z') },
      seven_day: { used_percentage: 48, resets_at: s('2026-12-25T02:00:00Z') },
    })
  })

  it('no session line is no 5-hour reading: not 0 %, and not unread', () => {
    expect(parseClaudeUsage(NO_SESSION, NOW)).toEqual({ at: NOW, seven_day: { used_percentage: 57, resets_at: s('2026-12-26T17:00:00Z') } })
  })

  it('a week at its limit', () => {
    expect(parseClaudeUsage(AT_LIMIT, NOW)).toEqual({ at: NOW, seven_day: { used_percentage: 100, resets_at: s('2026-12-23T11:00:00Z') } })
  })

  it('12pm is noon, and a reset in January read in December is next year\'s', () => {
    const late = Date.parse('2026-12-30T12:00:00Z')
    expect(parseClaudeUsage('Current session: 5% used · resets Jan 2 at 12pm (America/New_York)', late))
      .toEqual({ at: late, five_hour: { used_percentage: 5, resets_at: s('2027-01-02T17:00:00Z') } })
  })

  it('one read just after New Year in UTC, still the old year where it is said, is not next December', () => {
    const newYear = Date.parse('2027-01-01T03:00:00Z')
    expect(parseClaudeUsage('Current session: 70% used · resets Dec 31 at 11pm (America/Los_Angeles)', newYear)?.five_hour)
      .toEqual({ used_percentage: 70, resets_at: s('2027-01-01T07:00:00Z') })
  })

  it('a reset after a change of summer time is in the time it is said in', () => {
    const march = Date.parse('2027-03-12T12:00:00Z')
    expect(parseClaudeUsage('Current week (all models): 9% used · resets Mar 15 at 8am (America/New_York)', march)?.seven_day)
      .toEqual({ used_percentage: 9, resets_at: s('2027-03-15T12:00:00Z') })
  })

  it.each([
    ['signed out or on an API key: the session\'s cost', COST],
    ['nothing', ''],
    ['a session line it cannot read', RUNNING.replace('resets Dec 21 at 3:40pm (Asia/Saigon)', 'resets soon')],
    ['a week line with a time zone that is none', NO_SESSION.replace('(Asia/Saigon)', '(Mars/Base)')],
    ['over 100 %', AT_LIMIT.replace('100%', '140%')],
    ['a month that is none', AT_LIMIT.replace('Dec 23', 'Dex 23')],
  ])('%s is no reading, never a guess', (_, text) => {
    expect(parseClaudeUsage(text, NOW)).toBeNull()
  })
})

/** A Claude Code that answers what the test says, when it says. */
function fakeClaude(pid = 4242) {
  const starts: EngineStart[] = []
  const runs: Array<{ answer: (stdout: string, code?: number) => Promise<void>; end: (code?: number) => void; fail: () => Promise<void> }> = []
  const start = (options: EngineStart): EngineProcess => {
    starts.push(options)
    const stdout = new PassThrough()
    const child = Object.assign(new EventEmitter(), { stdin: null, stdout, stderr: null })
    let exited: (code: number | null) => void = () => {}
    const ended = new Promise<number | null>((resolve) => { exited = resolve })
    const end = (code = 0) => {
      stdout.once('end', () => child.emit('close', code)).end()
      exited(code)
    }
    runs.push({
      answer: async (text, code = 0) => {
        stdout.write(text)
        end(code)
        await vi.advanceTimersByTimeAsync(0)
      },
      end,
      fail: async () => {
        stdout.emit('error', new Error('EPIPE'))
        end(1)
        await vi.advanceTimersByTimeAsync(0)
      },
    })
    return { child: child as unknown as ChildProcess, pid, ended }
  }
  return { start, starts, runs }
}
const json = (result: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result })

describe('asking Claude Code', () => {
  let log: string[]
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
    log = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => { log.push(line) })
  })
  afterEach(() => {
    resetClaudeUsageForTests()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('in the account\'s own folder, with no settings, hooks, plugins, MCP, tools or session kept, and nothing on its input', async () => {
    const claude = fakeClaude()
    const read = readClaudeUsage({ configDir: '/fixture/work', env: { PATH: '/bin', CLAUDE_CONFIG_DIR: '/fixture/other' }, start: claude.start, claudePath: 'claude' })
    await claude.runs[0]!.answer(json(RUNNING))
    expect(await read).toEqual({ ok: true, report: parseClaudeUsage(RUNNING, NOW) })
    expect(claude.starts).toEqual([expect.objectContaining({
      file: 'claude',
      args: ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--tools', ''],
      env: { PATH: '/bin', CLAUDE_CONFIG_DIR: '/fixture/work' },
      stdin: 'ignore', stdout: 'pipe', stderr: 'ignore',
    })])
    // Kind and time only: no number, no folder.
    expect(log).toEqual(['[usage] claude read: read · 0 ms'])
  })

  it('the default account in the environment it is given', async () => {
    const claude = fakeClaude()
    const read = readClaudeUsage({ env: { PATH: '/bin' }, start: claude.start, claudePath: 'claude' })
    await claude.runs[0]!.answer(json(NO_SESSION))
    expect(await read).toMatchObject({ ok: true })
    expect(claude.starts[0]!.env).toEqual({ PATH: '/bin' })
  })

  it('an answer it cannot read, an error, or an end with nothing said is unreadable', async () => {
    for (const [said, code] of [[json(COST), 0], [JSON.stringify({ is_error: true, result: RUNNING }), 0], ['not json', 0], ['null', 0], ['', 1]] as const) {
      resetClaudeUsageForTests()
      const claude = fakeClaude()
      const read = readClaudeUsage({ configDir: '/fixture/work', start: claude.start, claudePath: 'claude' })
      await claude.runs[0]!.answer(said, code)
      expect(await read).toEqual({ ok: false, reason: 'unreadable' })
    }
    expect(log.at(-1)).toBe('[usage] claude read: unreadable · 0 ms')
  })

  it('out of descriptors, nothing started: unreadable; an output that breaks is no throw', async () => {
    const child = Object.assign(new EventEmitter(), { stdin: null, stdout: null, stderr: null })
    const none = { child: child as unknown as ChildProcess, pid: null, ended: Promise.resolve(null) }
    expect(await readClaudeUsage({ configDir: '/fixture/a', start: () => none, claudePath: 'claude' })).toEqual({ ok: false, reason: 'unreadable' })
    const claude = fakeClaude()
    const read = readClaudeUsage({ configDir: '/fixture/b', start: claude.start, claudePath: 'claude' })
    await claude.runs[0]!.fail()
    expect(await read).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('not installed is said', async () => {
    const missing = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' })
    expect(await readClaudeUsage({ start: () => { throw missing }, claudePath: 'claude' })).toEqual({ ok: false, reason: 'missing' })
    expect(await readClaudeUsage({ start: () => { throw new Error('EACCES') }, claudePath: 'claude' })).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('an answer stands 5 minutes for its folder; a fresh ask reads again', async () => {
    const claude = fakeClaude()
    const ask = (fresh = false) => readClaudeUsage({ configDir: '/fixture/work', fresh, start: claude.start, claudePath: 'claude' })
    const first = ask()
    await claude.runs[0]!.answer(json(RUNNING))
    await first
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1)
    expect(await ask()).toMatchObject({ ok: true, report: { at: NOW } })
    expect(claude.starts).toHaveLength(1)
    const fresh = ask(true)
    await claude.runs[1]!.answer(json(AT_LIMIT))
    expect(await fresh).toMatchObject({ ok: true, report: { seven_day: { used_percentage: 100 } } })
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    const later = ask()
    expect(claude.starts).toHaveLength(3)
    await claude.runs[2]!.answer(json(NO_SESSION))
    await later
  })

  it('one read at a time for a folder: asks meanwhile, fresh or not, wait for it', async () => {
    const claude = fakeClaude()
    const ask = (fresh = false) => readClaudeUsage({ configDir: '/fixture/work', fresh, start: claude.start, claudePath: 'claude' })
    const reads = [ask(), ask(true), ask()]
    await claude.runs[0]!.answer(json(RUNNING))
    expect(new Set(await Promise.all(reads)).size).toBe(1)
    expect(claude.starts).toHaveLength(1)
  })

  it('late at 10 s, and what it comes to is kept for the next ask', async () => {
    const claude = fakeClaude()
    const ask = () => readClaudeUsage({ configDir: '/fixture/work', start: claude.start, claudePath: 'claude' })
    const read = ask()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await read).toEqual({ ok: false, reason: 'late' })
    const again = ask()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await again).toEqual({ ok: false, reason: 'late' })
    await claude.runs[0]!.answer(json(RUNNING))
    expect(await ask()).toMatchObject({ ok: true, report: { five_hour: { used_percentage: 23 } } })
    expect(claude.starts).toHaveLength(1)
    expect(log).toEqual(['[usage] claude read: read · 20000 ms'])
  })

  it('Harness never ends it: one still running at 3 minutes is named in the log once, and holds its folder', async () => {
    const claude = fakeClaude(77)
    void readClaudeUsage({ configDir: '/fixture/work', start: claude.start, claudePath: 'claude' })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(log).toEqual(['[usage] claude read still running after 3 minutes · pid 77'])
    const again = readClaudeUsage({ configDir: '/fixture/work', start: claude.start, claudePath: 'claude' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await again).toEqual({ ok: false, reason: 'late' })
    claude.runs[0]!.end(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(claude.starts).toHaveLength(1)
  })

  it('at most 4 at once in all folders; the fifth is busy and starts nothing', async () => {
    const claude = fakeClaude()
    const reads = [1, 2, 3, 4].map((n) => readClaudeUsage({ configDir: `/fixture/${n}`, start: claude.start, claudePath: 'claude' }))
    expect(await readClaudeUsage({ configDir: '/fixture/5', start: claude.start, claudePath: 'claude' })).toEqual({ ok: false, reason: 'busy' })
    expect(claude.starts).toHaveLength(4)
    for (const run of claude.runs) await run.answer(json(NO_SESSION))
    await Promise.all(reads)
    const fifth = readClaudeUsage({ configDir: '/fixture/5', start: claude.start, claudePath: 'claude' })
    await claude.runs[4]!.answer(json(NO_SESSION))
    expect(await fifth).toMatchObject({ ok: true })
  })

  it('an answer past its bound is not read', async () => {
    const claude = fakeClaude()
    const read = readClaudeUsage({ configDir: '/fixture/work', start: claude.start, claudePath: 'claude' })
    await claude.runs[0]!.answer(json(RUNNING + ' '.repeat(300_000)))
    expect(await read).toEqual({ ok: false, reason: 'unreadable' })
  })
})
