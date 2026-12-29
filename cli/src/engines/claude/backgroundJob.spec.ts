import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { conflictingBackgroundJob, stopConflictingBackgroundJob, type ClaudeAgentListEntry } from './backgroundJob.js'

const BG_MATCH: ClaudeAgentListEntry = { id: '06b52258', sessionId: 's1', kind: 'background' }
const BG_OTHER: ClaudeAgentListEntry = { id: 'aaaa1111', sessionId: 's2', kind: 'background' }
const INTERACTIVE_MATCH: ClaudeAgentListEntry = { sessionId: 's1', kind: 'interactive', pid: 1 }

describe('conflictingBackgroundJob', () => {
  it('finds the live background job holding the exact session', () => {
    expect(conflictingBackgroundJob([BG_OTHER, BG_MATCH], 's1')).toEqual(BG_MATCH)
  })
  it('ignores a different session id', () => {
    expect(conflictingBackgroundJob([BG_OTHER], 's1')).toBeNull()
  })
  it('ignores a non-background kind even with the same session id', () => {
    expect(conflictingBackgroundJob([INTERACTIVE_MATCH], 's1')).toBeNull()
  })
  it('ignores an entry with no id', () => {
    expect(conflictingBackgroundJob([{ sessionId: 's1', kind: 'background' }], 's1')).toBeNull()
  })
  it('is null for an empty list', () => {
    expect(conflictingBackgroundJob([], 's1')).toBeNull()
  })
})

describe('stopConflictingBackgroundJob', () => {
  it('stops the live background job holding the exact session, then waits for it to leave the listing', async () => {
    const calls: Array<{ args: readonly string[]; timeoutMs: number }> = []
    let listCount = 0
    const exec = async (bin: string, args: readonly string[], timeoutMs: number) => {
      calls.push({ args, timeoutMs })
      if (args[0] === 'agents') {
        listCount++
        // First list: still held. Second list (after stop): gone.
        return JSON.stringify(listCount === 1 ? [BG_MATCH] : [])
      }
      if (args[0] === 'stop') return ''
      throw new Error(`unexpected exec ${args.join(' ')}`)
    }
    expect(await stopConflictingBackgroundJob({ bin: 'claude', sessionId: 's1', exec })).toEqual({ job: '06b52258', stopped: true })
    expect(calls).toEqual([
      { args: ['agents', '--json'], timeoutMs: 3_000 },
      { args: ['stop', '06b52258'], timeoutMs: 3_000 },
      { args: ['agents', '--json'], timeoutMs: 3_000 },
    ])
  })

  it('never stops a background job that is not the exact session being resumed', async () => {
    const calls: string[][] = []
    const exec = async (_bin: string, args: readonly string[]) => {
      calls.push([...args])
      return args[0] === 'agents' ? JSON.stringify([BG_OTHER]) : ''
    }
    expect(await stopConflictingBackgroundJob({ bin: 'claude', sessionId: 's1', exec })).toBeNull()
    expect(calls).toEqual([['agents', '--json']])
  })

  it('is a no-op when the listing fails (missing subcommand, non-zero exit, timeout)', async () => {
    const calls: string[][] = []
    const exec = async (_bin: string, args: readonly string[]) => { calls.push([...args]); return null }
    await expect(stopConflictingBackgroundJob({ bin: 'claude', sessionId: 's1', exec })).resolves.toBeNull()
    expect(calls).toEqual([['agents', '--json']])
  })

  it('is a no-op when the listing is not the documented JSON array', async () => {
    const exec = async (_bin: string, args: readonly string[]) => args[0] === 'agents' ? 'not json' : ''
    await expect(stopConflictingBackgroundJob({ bin: 'claude', sessionId: 's1', exec })).resolves.toBeNull()
  })

  it('says the job it could not stop when the stop call itself fails, without throwing', async () => {
    const exec = async (_bin: string, args: readonly string[]) =>
      args[0] === 'agents' ? JSON.stringify([BG_MATCH]) : null
    await expect(stopConflictingBackgroundJob({ bin: 'claude', sessionId: 's1', exec })).resolves.toEqual({ job: '06b52258', stopped: false })
  })

  it('gives up waiting for the job to leave the listing after its bounded budget, never hanging', async () => {
    let clock = 0
    const now = () => clock
    const sleep = async (ms: number) => { clock += ms }
    let listCalls = 0
    const exec = async (_bin: string, args: readonly string[]) => {
      if (args[0] === 'stop') return ''
      listCalls++
      return JSON.stringify([BG_MATCH]) // never leaves the listing
    }
    expect(await stopConflictingBackgroundJob({ bin: 'claude', sessionId: 's1', exec, now, sleep, pollBudgetMs: 1_000, pollIntervalMs: 250 }))
      .toEqual({ job: '06b52258', stopped: true })
    // One list before the stop, then polls while now() < deadline (4 more at 250ms steps to reach 1000).
    expect(listCalls).toBe(5)
    expect(clock).toBeGreaterThanOrEqual(1_000)
  })

  it('passes the launch binary, session env and bin through to every call', async () => {
    const seen: Array<{ bin: string; env?: NodeJS.ProcessEnv }> = []
    const env = { CLAUDE_CONFIG_DIR: '/custom' }
    const exec = async (bin: string, args: readonly string[], _timeoutMs: number, callEnv?: NodeJS.ProcessEnv) => {
      seen.push({ bin, env: callEnv })
      return args[0] === 'agents' ? JSON.stringify([]) : ''
    }
    await stopConflictingBackgroundJob({ bin: '/opt/claude/claude', sessionId: 's1', env, exec })
    expect(seen).toEqual([{ bin: '/opt/claude/claude', env }])
  })
})

// A Claude Code whose `agents --json` or `stop` answers and exits while a process it started holds its output, as one
// started beside it at the same moment can on Windows (#5749). A stand-in, never the real claude: it lists one job until
// it is stopped. `stop` is an act, so its exit code is the truth; the listing is one JSON array, which one cut short never
// parses. Each holder's pid goes to a file, to end it after.
describe.skipIf(process.platform === 'win32')('a background job whose claude another process holds the output of', () => {
  const standIn = (held: 'agents' | 'stop', stopExit = 0) => {
    const root = mkdtempSync(join(tmpdir(), 'claude-held-'))
    const pids = join(root, 'holders'), stopped = join(root, 'stopped'), bin = join(root, 'claude')
    writeFileSync(bin, `#!${process.execPath}
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const [command, id] = process.argv.slice(2)
if (command === ${JSON.stringify(held)}) {
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: ['ignore', 'inherit', 'inherit'] })
  fs.appendFileSync(${JSON.stringify(pids)}, holder.pid + '\\n')
  holder.unref()
}
if (command === 'agents') console.log(JSON.stringify(fs.existsSync(${JSON.stringify(stopped)}) ? [] : [{ id: 'job1', sessionId: 's1', kind: 'background' }]))
else if (command === 'stop' && id === 'job1') { fs.writeFileSync(${JSON.stringify(stopped)}, ''); process.exitCode = ${stopExit} }
else process.exitCode = 2
`, { mode: 0o700 })
    const end = (): void => {
      const started = existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').map(Number).filter((pid) => pid > 0) : []
      for (const pid of started) try { process.kill(pid) } catch { /* gone */ }
      rmSync(root, { recursive: true, force: true })
    }
    return { bin, end }
  }
  const stop = async (held: 'agents' | 'stop', stopExit = 0) => {
    const { bin, end } = standIn(held, stopExit)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      return await stopConflictingBackgroundJob({ bin, sessionId: 's1', listTimeoutMs: 2_000, stopTimeoutMs: 2_000 })
    } finally {
      warn.mockRestore()
      end()
    }
  }

  it('takes a stop that exited 0 as stopped', async () => {
    expect(await stop('stop')).toEqual({ job: 'job1', stopped: true })
  })

  it('takes a stop that exited 1 as not stopped', async () => {
    expect(await stop('stop', 1)).toEqual({ job: 'job1', stopped: false })
  })

  it('reads a listing that exited 0 and parses whole', async () => {
    expect(await stop('agents')).toEqual({ job: 'job1', stopped: true })
  })
})
