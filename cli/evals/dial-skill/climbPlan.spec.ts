import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { chunkOf, execCapOf, exitAction, passArgs, unitsOf, type CodexPassFlags, type Pass } from './lib/climbPlan.js'

const CLI_DIR = join(import.meta.dirname, '..', '..')
const NEED = new Set(['need-a.claude', 'need-b.claude', 'need-a.codex'])

const claudePass: Pass = {
  flow: 'evals/dial-skill/flow-climb', variant: 'v3', split: 'train', cases: ['need-a', 'no-need'], reps: 1,
  engine: 'claude', capUsd: 512.3456, execCap: null, approve: true, rerunFailed: false,
}
const codexPass: Pass = {
  flow: 'evals/dial-skill/flow-codex-climb', variant: 'baseline', split: 'val', cases: ['need-a'], reps: 4,
  engine: 'codex', capUsd: 87.5, execCap: execCapOf(10, 4), approve: true, rerunFailed: true,
}
const codexFlags: CodexPassFlags = { home: '/tmp/codex-home', auth: '/tmp/auth.json', ignorePids: ['41', '42'] }

describe('the units a chunk spends', () => {
  it('counts a need case-rep three Claude units and a no-need one, plus a probe', () => {
    expect(unitsOf('claude', NEED, [{ id: 'need-a.claude', reps: [0, 1] }, { id: 'no-need.claude', reps: [0] }]))
      .toEqual({ claude: 2 * 3 + 1 + 1, codex: 0 })
    expect(unitsOf('claude', NEED, [])).toEqual({ claude: 1, codex: 0 })
  })

  it('counts a Codex case-rep one Codex run, and its judge as Claude units', () => {
    expect(unitsOf('codex', NEED, [{ id: 'need-a.codex', reps: [0, 1] }, { id: 'no-need.codex', reps: [0, 1, 2] }]))
      .toEqual({ claude: 2 * 2, codex: 5 + 1 })
  })
})

describe('a chunk', () => {
  const pending = [
    { id: 'need-a.claude', reps: [0] },
    { id: 'need-b.claude', reps: [0, 1] },
    { id: 'no-need.claude', reps: [0] },
  ]
  const roomy = { engine: 'claude' as const, secondsLeft: 1e9, latency: 60 }

  it('is not cut by units: there is no daily cap', () => {
    expect(chunkOf(pending, roomy)).toEqual(pending)
    expect(chunkOf(pending, { ...roomy, secondsLeft: Infinity })).toEqual(pending)
  })

  it('gives no chunk 10 minutes before the window ends when a case-rep takes 15 minutes', () => {
    expect(chunkOf(pending, { ...roomy, secondsLeft: 600, latency: 900 })).toBeNull()
  })

  it('plans the probe, then case-reps in waves of the concurrency, each at least 300 s with the judge after', () => {
    // 60 s rows count as 300 s: a wave is 300 + 120 s of judge, after the probe's 120 s; a fourth case-rep is a second wave.
    expect(chunkOf(pending, { ...roomy, latency: 60, secondsLeft: 539 })).toBeNull()
    expect(chunkOf(pending, { ...roomy, latency: 60, secondsLeft: 959 })).toEqual([pending[0], pending[1]])
    expect(chunkOf(pending, { ...roomy, latency: 60, secondsLeft: 960 })).toEqual(pending)
    // Before any row has a latency, a case-rep takes the whole timeout, its judge in it; Codex runs one at a time.
    const codex = [{ id: 'no-need.codex', reps: [0, 1] }]
    expect(chunkOf(codex, { ...roomy, engine: 'codex', latency: null, secondsLeft: 120 + 2 * 1500 - 1 })).toBeNull()
    expect(chunkOf(codex, { ...roomy, engine: 'codex', latency: null, secondsLeft: 120 + 2 * 1500 })).toEqual(codex)
  })

})

describe('the runner\'s arguments', () => {
  it('builds the runner\'s arguments for Claude and Codex', () => {
    expect(passArgs(claudePass, null)).toEqual([
      '--flow', 'evals/dial-skill/flow-climb', '--variant', 'v3', '--follow-ups', '--condition', 'crowd',
      '--split', 'train', '--cases', 'need-a,no-need', '--reps', '1', '--concurrency', '3', '--timeout-s', '1500',
      '--spend-cap-usd', '512.35', '--approve-harness',
    ])
    expect(passArgs({ ...claudePass, approve: false }, null)).not.toContain('--approve-harness')

    expect(execCapOf(10, 4)).toBe(19)
    expect(passArgs(codexPass, codexFlags)).toEqual([
      '--flow', 'evals/dial-skill/flow-codex-climb', '--variant', 'baseline', '--agents', 'codex', '--follow-ups',
      '--condition', 'crowd', '--split', 'val', '--cases', 'need-a', '--reps', '4', '--concurrency', '1',
      '--timeout-s', '1500', '--spend-cap-usd', '87.50', '--approve-harness',
      '--codex-exec-cap', '19', '--codex-home', '/tmp/codex-home', '--codex-auth', '/tmp/auth.json',
      '--codex-ignore-pid', '41', '--codex-ignore-pid', '42', '--rerun-failed',
    ])
    expect(passArgs({ ...codexPass, approve: false, rerunFailed: false }, { ...codexFlags, ignorePids: [] })).toEqual([
      '--flow', 'evals/dial-skill/flow-codex-climb', '--variant', 'baseline', '--agents', 'codex', '--follow-ups',
      '--condition', 'crowd', '--split', 'val', '--cases', 'need-a', '--reps', '4', '--concurrency', '1',
      '--timeout-s', '1500', '--spend-cap-usd', '87.50',
      '--codex-exec-cap', '19', '--codex-home', '/tmp/codex-home', '--codex-auth', '/tmp/auth.json',
    ])
    expect(() => passArgs(codexPass, null)).toThrow()
  })

  it('uses only flags the runner lists', () => {
    const help = spawnSync(process.execPath, ['--import', 'tsx', join('evals', 'dial-skill', 'run-eval.mjs'), '--help'], { cwd: CLI_DIR, encoding: 'utf8' })
    const listed = new Set(help.stderr.match(/--[a-z][a-z-]*/g))
    const used = [...passArgs(claudePass, null), ...passArgs(codexPass, codexFlags)].filter((arg) => arg.startsWith('--'))

    expect(used.length).toBeGreaterThan(0)
    expect(used.filter((flag) => !listed.has(flag))).toEqual([])
  })
})

describe('the runner\'s exit', () => {
  it('maps each runner exit to its action', () => {
    expect(exitAction(0)).toBe('go')
    expect(exitAction(1)).toBe('go')
    expect(exitAction(3)).toBe('pause')
    expect(exitAction(5)).toBe('retry-once')
    expect(exitAction(2)).toBe('refused')
    for (const code of [4, 6, 7, 137, 'SIGKILL']) expect(exitAction(code)).toBe('stop')
  })
})
