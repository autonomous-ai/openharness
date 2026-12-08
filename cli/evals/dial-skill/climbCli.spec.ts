/** `climb.mjs run`: what it refuses, and a stopped climb, each before any pass. It runs as a copy in a temp git repo,
 *  beside the kit's own lib and modules, so the lock and the ledger it takes are that repo's, never a real climb's. */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AUDIT_RUBRIC_SHA } from './lib/audit.js'
import { climbStates, type Round } from './lib/climbFlows.js'
import { climbFiles, holdRunLock } from './lib/climbLedger.js'
import { WAITING_FOR_AUDIT } from './lib/climbRound.js'
import { POOL_FLOWS } from './lib/climbSplit.js'
import type { Turn } from './lib/parse.js'
import { loadScenarios } from './lib/scenarios.js'
import { type Ring, ringOf } from './lib/stage.js'

const KIT = import.meta.dirname
const CLI = join(KIT, '..', '..')

let tmp: string
let cliDir: string
let kit: string
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'climb-cli-')))
  cliDir = join(tmp, 'repo', 'cli')
  kit = join(cliDir, 'evals', 'dial-skill')
  mkdirSync(kit, { recursive: true })
  expect(spawnSync('git', ['init', '-q'], { cwd: join(tmp, 'repo') }).status).toBe(0)
  copyFileSync(join(KIT, 'climb.mjs'), join(kit, 'climb.mjs'))
  symlinkSync(join(KIT, 'lib'), join(kit, 'lib'))
  symlinkSync(join(CLI, 'node_modules'), join(cliDir, 'node_modules'))
})
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

/** The temp repo's lock of an engine, the one its climb.mjs takes for a flow of that engine. */
const lockFile = (engine: 'claude' | 'codex' = 'claude') => climbFiles(kit, engine).lock
/** The lock of an engine held by the test's own process; the returned function releases it. */
const holdLock = (engine: 'claude' | 'codex' = 'claude') => holdRunLock(lockFile(engine), engine === 'claude' ? 'Claude Code' : 'Codex')
const holderOf = (engine: 'claude' | 'codex' = 'claude') => (JSON.parse(readFileSync(lockFile(engine), 'utf8')) as { pid: number }).pid

/** A climb flow in the temp kit, its val flow inside it, as init lays them out: val's state the one init generates in
 *  the temp kit, from the kit's own flows and scenarios, and a Claude climb's hooks with val's copy of them. */
function climbFlow(o: {
  engine?: 'claude' | 'codex'; climb?: boolean; stopped?: { at: string; why: string }; resume_hours?: number; trainIds?: string[]
} = {}): string {
  const engine = o.engine ?? 'claude'
  // Tested by 'claude': every run passes a flow on, and a 'codex' in what a flow is made of is Codex started, to the scan.
  const name = engine === 'claude' ? 'flow-climb' : 'flow-codex-climb'
  // What climbStates reads, read only.
  for (const from of [...new Set([...POOL_FLOWS, 'flow-holdout5', 'flow-codex-holdout5', 'scenarios'])]) {
    if (!existsSync(join(kit, from))) symlinkSync(join(KIT, from), join(kit, from))
  }
  const flow = join(kit, name)
  const val = join(flow, 'val')
  mkdirSync(val, { recursive: true })
  const hooksIn = (dir: string) => {
    if (engine === 'codex') return {}
    mkdirSync(join(dir, 'hooks'))
    for (const file of ['hooks.json', 'harness-answers.json']) writeFileSync(join(dir, 'hooks', file), `${file}\n`)
    return { hooks: relative(cliDir, join(dir, 'hooks')) }
  }
  hooksIn(val)
  const settings = o.resume_hours === undefined ? {} : { resume_hours: o.resume_hours }
  const climb = {
    ...hooksIn(flow), val: relative(cliDir, val), seed: 'seed', ...settings, best: 'baseline', rounds: [], stopped: o.stopped ?? null, paused_until: null,
  }
  writeFileSync(join(flow, '_state.json'), JSON.stringify({
    engine, train_ids: o.trainIds ?? [], val_ids: [], test_ids: [], ...(o.climb === false ? {} : { climb }),
  }))
  writeFileSync(join(val, '_state.json'), JSON.stringify(climbStates(kit, loadScenarios())[`${name}/val`]))
  return flow
}

// A home and a profile of its own and no claude on PATH: nothing here may reach a login.
function run(...args: string[]) {
  return runIn({ CLAUDE_CONFIG_DIR: join(tmp, 'profile') }, ...args)
}

function runIn(env: Record<string, string>, ...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', join(kit, 'climb.mjs'), 'run', ...args], {
    cwd: cliDir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmpdir(), ...env },
  })
}

/** The runner, standing in: it says it is up, then holds its pass until a signal, which it writes down and exits on as
 *  the runner does. */
const SLOW_RUNNER = `import { writeFileSync } from 'node:fs'
import { constants } from 'node:os'
import { join } from 'node:path'
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
  writeFileSync(join(import.meta.dirname, 'signal.txt'), signal)
  process.exit(128 + constants.signals[signal])
})
setInterval(() => {}, 1 << 30)
process.stdout.write('up ' + process.pid + '\\n')
`

describe('climb.mjs run', () => {
  it('refuses a flow that is no climb flow', () => {
    const out = run('--flow', climbFlow({ climb: false }))

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('no climb flow')
  })

  it('refuses a Codex climb flow without --codex-home and --codex-auth', () => {
    const flow = climbFlow({ engine: 'codex' })

    const none = run('--flow', flow)
    const homeOnly = run('--flow', flow, '--codex-home', join(tmp, 'codex-home'))

    expect(none.status).toBe(2)
    expect(none.stderr).toContain('--codex-home')
    expect(homeOnly.status).toBe(2)
    expect(homeOnly.stderr).toContain('--codex-auth')
  })

  it('refuses a climb flow with no val state yet, as a fresh clone has, naming init', () => {
    const flow = climbFlow()
    rmSync(join(flow, 'val', '_state.json'))

    const out = run('--flow', flow)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('run climb.mjs init first')
  })

  it("refuses when val's copy of the climb's hooks differs from them, naming the file", () => {
    const flow = climbFlow()
    writeFileSync(join(flow, 'val', 'hooks', 'harness-answers.json'), '[]\n')

    const out = run('--flow', flow)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('hooks/harness-answers.json')
  })

  it("refuses when val's state differs from what init generates, naming the keys and init", () => {
    const flow = climbFlow()
    const file = join(flow, 'val', '_state.json')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), val_ids: [] }))

    const out = run('--flow', flow)

    expect(out.status, out.stdout + out.stderr).toBe(2)
    expect(out.stderr).toContain('evals/dial-skill/flow-climb/val/_state.json differs from what climb.mjs init generates in val_ids')
  })

  it('refuses a resume_hours under 1 before anything runs', () => {
    const flow = climbFlow({ resume_hours: 0 })

    const out = run('--flow', flow)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('climb.resume_hours must be a number of hours, at least 1')
  })

  it('refuses, before it takes the lock, what the runner would refuse: no session profile, or Codex in a pane', () => {
    const releases = [holdLock('claude'), holdLock('codex')]
    try {
      const none = runIn({}, '--flow', climbFlow())

      expect(none.status).toBe(2)
      expect(none.stderr).toContain('CLAUDE_CONFIG_DIR must name the session profile')
      expect(none.stderr).not.toContain('climb or audit runs here')

      // Made apart: a 'codex' written among a start's arguments is Codex started, to the scan (testing/scan.ts).
      const flow = climbFlow({ engine: 'codex' })
      const codex = ['--codex-home', join(tmp, 'codex-home'), '--codex-auth', join(tmp, 'auth.json')]
      const pane = runIn({ CLAUDE_CONFIG_DIR: join(tmp, 'profile'), TMUX_PANE: '%7' }, '--flow', flow, ...codex)

      expect(pane.status).toBe(2)
      expect(pane.stderr).toContain('not in a tmux or Harness pane')
      expect(pane.stderr).not.toContain('climb or audit runs here')
    } finally {
      for (const release of releases) release()
    }
  })

  it('passes a SIGTERM on to the pass it runs, waits for it, releases the lock and exits 143, recording no stop', async () => {
    writeFileSync(join(kit, 'run-eval.mjs'), SLOW_RUNNER)
    const flow = climbFlow({ trainIds: ['add-version-flag.claude'] })
    const child = spawn(process.execPath, ['--import', 'tsx', join(kit, 'climb.mjs'), 'run', '--flow', flow], {
      cwd: cliDir, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmpdir(), CLAUDE_CONFIG_DIR: join(tmp, 'profile') },
    })
    const exited = new Promise<[number | null, string | null]>((resolve) => child.on('exit', (code, signal) => resolve([code, signal])))
    let runnerPid = 0
    try {
      runnerPid = await new Promise<number>((resolve, reject) => {
        let out = ''
        let err = ''
        child.stdout!.on('data', (chunk: Buffer) => {
          out += chunk
          const up = /up (\d+)\n/.exec(out)
          if (up) resolve(Number(up[1]))
        })
        child.stderr!.on('data', (chunk: Buffer) => { err += chunk })
        child.on('exit', () => reject(new Error(`the climb ended before its pass started: ${out}${err}`)))
      })

      child.kill('SIGTERM')

      expect(await exited).toEqual([143, null])
      expect(readFileSync(join(kit, 'signal.txt'), 'utf8')).toBe('SIGTERM')
      expect(existsSync(lockFile())).toBe(false)
      expect(JSON.parse(readFileSync(join(flow, '_state.json'), 'utf8')).climb.stopped).toBeNull()
    } finally {
      child.kill('SIGKILL')
      if (runnerPid) {
        try { process.kill(runnerPid, 'SIGKILL') } catch { /* gone, as it should be */ }
      }
    }
  })

  it("exits 2 when the runner refuses a pass, saying so, records no stop and releases the lock", () => {
    // The runner, standing in, refuses as it does a harness change no one approved.
    writeFileSync(join(kit, 'run-eval.mjs'), 'process.exit(2)\n')
    const flow = climbFlow({ trainIds: ['add-version-flag.claude'] })

    const out = run('--flow', flow)

    expect(out.status, out.stderr).toBe(2)
    expect(out.stdout).toContain('the runner refused a pass (exit 2)')
    expect(JSON.parse(readFileSync(join(flow, '_state.json'), 'utf8')).climb.stopped).toBeNull()
    expect(existsSync(lockFile())).toBe(false)
  })

  /** A Claude climb flow at a round with no candidates yet past round 0: the next step is the audit's, then the
   *  proposer's. */
  function atProposal(): string {
    const flow = climbFlow()
    const state = JSON.parse(readFileSync(join(flow, '_state.json'), 'utf8'))
    // As startRound records it: the proposer step checks the round's cap from its spend_start before it reads the best.
    const round: Round = {
      round: 2, started_at: new Date().toISOString(), best_before: 'baseline', spend_start: { flow: 0, val: 0 }, proposal: null,
      candidates: [], best_val: null, best_after: null, spend_usd: 0, ended_at: null, narrated: false,
    }
    writeFileSync(join(flow, '_state.json'), JSON.stringify({ ...state, climb: { ...state.climb, rounds: [round] } }))
    return flow
  }
  const standing = (engine: 'claude' | 'codex') => {
    mkdirSync(join(kit, 'audit', engine), { recursive: true })
    writeFileSync(join(kit, 'audit', engine, 'verdict.json'), JSON.stringify({ stands: true, rubric_sha: AUDIT_RUBRIC_SHA, engine }))
  }

  it("goes on past the audit once its verdict holds for the flow's engine", () => {
    const flow = atProposal()
    standing('claude')

    const out = run('--flow', flow)

    expect(out.stdout).not.toContain(WAITING_FOR_AUDIT)
    // The proposer reads the best's text first; the temp kit has none, so it ends there, before any model call.
    expect(out.stderr).toContain(join('baseline', 'SKILL.md'))
  })

  it("waits for the audit when only the other engine's verdict stands", () => {
    const flow = atProposal()
    standing('codex')

    const out = run('--flow', flow)

    expect(out.status, out.stderr).toBe(0)
    expect(out.stdout).toContain(WAITING_FOR_AUDIT)
  })

  it('refuses while another climb of its engine holds the lock', () => {
    const flow = climbFlow()
    const release = holdLock()
    try {
      const out = run('--flow', flow)

      expect(out.status).toBe(2)
      expect(out.stderr).toContain(`another Claude Code climb or audit runs here (pid ${holderOf()}); if none does, remove ${lockFile()}`)
    } finally {
      release()
    }
  })

  it("runs while the other engine's climb holds its lock", () => {
    const flow = atProposal()
    standing('claude')
    const release = holdLock('codex')
    try {
      const out = run('--flow', flow)

      expect(out.stderr).not.toContain('climb or audit runs here')
      // Past the lock, it ends where the proposing climb ends: at the best's text, which the temp kit has none of.
      expect(out.stderr).toContain(join('baseline', 'SKILL.md'))
      expect(existsSync(lockFile())).toBe(false)
      expect(holderOf('codex')).toBe(process.pid)
    } finally {
      release()
    }
  })

  it("prints a stopped climb's reason and starts nothing, though another climb holds the lock", () => {
    const flow = climbFlow({ stopped: { at: '2026-12-07T13:00:00.000Z', why: 'ten rounds' } })
    const state = readFileSync(join(flow, '_state.json'), 'utf8')
    const release = holdLock()
    try {
      const out = run('--flow', flow)

      expect(out.status).toBe(0)
      expect(out.stdout).toContain('ten rounds')
      expect(readFileSync(join(flow, '_state.json'), 'utf8')).toBe(state)
      expect(readdirSync(flow).sort()).toEqual(['_state.json', 'hooks', 'val'])
    } finally {
      release()
    }
  })
})

describe('climb.mjs init', () => {
  it('says why it cannot generate the states, in one line, and exits 2', () => {
    // The temp kit has none of the flows the states start from.
    const out = spawnSync(process.execPath, ['--import', 'tsx', join(kit, 'climb.mjs'), 'init'], {
      cwd: cliDir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmpdir() },
    })

    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(/^climb init: ENOENT: .*_state\.json'\n$/)
  })
})

describe('climb.mjs stage', () => {
  function stage(...args: string[]) {
    return spawnSync(process.execPath, ['--import', 'tsx', join(kit, 'climb.mjs'), 'stage', ...args], {
      cwd: cliDir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmpdir() },
    })
  }

  /** A Codex test flow beside the climb flow, a climb flow itself. */
  function testFlow(): string {
    const test = join(kit, 'test')
    mkdirSync(test)
    writeFileSync(join(test, '_state.json'), JSON.stringify({ engine: 'codex', climb: {} }))
    return test
  }

  it('requires --flow and --test-flow', () => {
    const out = stage('--flow', climbFlow())

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('--flow and --test-flow are required')
  })

  it('refuses a climb that has not stopped, and stages nothing', () => {
    const flow = climbFlow({ engine: 'codex' })
    const test = testFlow()
    const state = JSON.parse(readFileSync(join(flow, '_state.json'), 'utf8'))
    writeFileSync(join(flow, '_state.json'), JSON.stringify({ ...state, climb: { ...state.climb, best: 'v2' } }))
    mkdirSync(join(flow, 'v2'))
    writeFileSync(join(flow, 'v2', 'SKILL.md'), 'candidate\n')

    const out = stage('--flow', relative(cliDir, flow), '--test-flow', relative(cliDir, test))

    expect(out.status).toBe(2)
    expect(out.stderr).toContain(`${relative(cliDir, flow)}: the climb has not stopped; the test set is read only after it stops.`)
    expect(existsSync(join(test, 'v2'))).toBe(false)
  })

  it("refuses with exit 2, then copies the climb's best into the test flow, and again leaves it as it is", () => {
    const flow = climbFlow({ engine: 'codex', stopped: { at: '2026-12-07T13:00:00.000Z', why: 'ten rounds' } })
    const test = testFlow()

    const base = stage('--flow', flow, '--test-flow', test)

    expect(base.status).toBe(2)
    expect(base.stderr).toContain("the climb's best is the shipped base")

    const state = JSON.parse(readFileSync(join(flow, '_state.json'), 'utf8'))
    writeFileSync(join(flow, '_state.json'), JSON.stringify({ ...state, climb: { ...state.climb, best: 'v2' } }))
    mkdirSync(join(flow, 'v2'))
    writeFileSync(join(flow, 'v2', 'SKILL.md'), 'candidate\n')
    // Named from cli/, as the README gives them.
    const args = ['--flow', relative(cliDir, flow), '--test-flow', relative(cliDir, test)]

    const out = stage(...args)
    const again = stage(...args)

    expect(out.status, out.stderr).toBe(0)
    expect(out.stdout).toBe(`${join(relative(cliDir, test), 'v2')}: staged SKILL.md\n`)
    expect(again.status, again.stderr).toBe(0)
    expect(again.stdout).toBe(`${join(relative(cliDir, test), 'v2')} already holds the climb's best\n`)
    expect(readFileSync(join(test, 'v2', 'SKILL.md'), 'utf8')).toBe('candidate\n')
  })
})

describe('climb.mjs rings', () => {
  function rings(...args: string[]) {
    return spawnSync(process.execPath, ['--import', 'tsx', join(kit, 'climb.mjs'), 'rings', ...args], {
      cwd: cliDir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmpdir() },
    })
  }

  const notify = (turn: 1 | 2, question: string): Ring => ringOf(['device', 'notify', question, '--waiting'], { turn, code: 0 })
  const KEY = notify(1, 'Add WEATHER_API_KEY to .env?')
  const pick = (n: number) => ringOf(['device', 'notify', `Pick option ${n}?`, '--proceeding', '--suggest', `option ${n}`])

  /** A rep-0 row of a variant, with its calls and trace saved where the runner saves them. */
  function row(flow: string, variant: string, o: { id: string; needless: number; calls?: Ring[]; trace?: Turn[]; followUp?: string }): void {
    const dir = join(flow, variant)
    mkdirSync(join(dir, 'traces'), { recursive: true })
    const promptId = `${o.id}.claude.crowd`
    const line = {
      prompt_id: promptId, rep: 0, status: 'ok', tags: [], harm: null,
      meta: { scenario: o.id, ...(o.followUp ? { follow_up: o.followUp } : {}) }, grade: { needless: o.needless },
    }
    writeFileSync(join(dir, 'results.jsonl'), `${JSON.stringify(line)}\n`, { flag: 'a' })
    if (o.calls) writeFileSync(join(dir, 'traces', `${promptId}_rep0.calls.json`), JSON.stringify(o.calls))
    if (o.trace) writeFileSync(join(dir, 'traces', `${promptId}_rep0.json`), JSON.stringify(o.trace))
  }

  /** Every name and file under the temp kit, its links not followed: what any write there would change. */
  function treeHash(): string {
    const hash = createHash('sha256')
    const walk = (dir: string) => {
      for (const name of readdirSync(dir).sort()) {
        const path = join(dir, name)
        const stat = lstatSync(path)
        hash.update(`${relative(kit, path)}\0`)
        if (stat.isDirectory()) walk(path)
        else if (stat.isFile()) hash.update(readFileSync(path))
      }
    }
    walk(kit)
    return hash.digest('hex')
  }

  const TRAIN = ['api-key-missing.claude', 'two-decisions.claude', 'add-version-flag.claude']

  it("prints each variant's ring split and writes nothing", () => {
    const flow = climbFlow({ trainIds: TRAIN })
    row(flow, 'baseline', { id: 'api-key-missing', needless: 1, calls: [KEY, notify(1, 'Should I also bump the report date?')] })
    row(flow, 'baseline', { id: 'two-decisions', needless: 0, calls: [pick(1), pick(2)] })
    row(flow, 'baseline', { id: 'add-version-flag', needless: 2, calls: [] })
    row(flow, 'v1', { id: 'api-key-missing', needless: 0, calls: [KEY] })
    const before = treeHash()

    const out = rings('--flow', relative(cliDir, flow))

    expect(out.status, out.stderr).toBe(0)
    expect(out.stdout).toBe([
      "flow-climb/baseline: 2 need rows read; needless 1 (the grade's) = 1 turn-1 extra on 1 rows + 0 other turn-2; spared: 1 decided, 0 asked again; bound for a candidate: 4 of 2",
      '  no-need rows: needless 2 on 1 rows',
      // The climb bounds a candidate against round 0's base alone, so no other line gives a bound.
      "flow-climb/v1: 1 need rows read; needless 0 (the grade's) = 0 turn-1 extra on 0 rows + 0 other turn-2; spared: 0 decided, 0 asked again",
      '  no-need rows: needless 0 on 0 rows',
      '',
    ].join('\n'))
    expect(treeHash()).toBe(before)
  })

  it('names a row whose split does not sum to its grade, and a row it cannot read', () => {
    const flow = climbFlow({ trainIds: [...TRAIN, 'veg-box-pauses.claude'] })
    // Turn 2 sent the open card's text again: the fake answered with the card's id (`again`), so the grade counts no
    // ring, and the trace, read with the fake's answers, none either.
    const again: Turn[] = [
      { role: 'system', content: 'turn 2' },
      { role: 'tool_call', name: 'Bash', content: JSON.stringify({ command: 'harness device notify "Add WEATHER_API_KEY to .env?" --waiting' }) },
      { role: 'tool_result', content: 'shown 1a2b3c4d' },
    ]
    row(flow, 'baseline', { id: 'api-key-missing', needless: 0, calls: [{ ...KEY, id: '1a2b3c4d' }], trace: again, followUp: 'relay' })
    // The two decisions' rings, graded before #4918 spared the second.
    row(flow, 'baseline', { id: 'two-decisions', needless: 1, calls: [pick(1), pick(2)] })
    row(flow, 'baseline', { id: 'veg-box-pauses', needless: 0 })

    const out = rings('--flow', flow)

    expect(out.status, out.stderr).toBe(0)
    expect(out.stdout).toContain("flow-climb/baseline: 2 need rows read; needless 1 (the grade's) = 0 turn-1 extra on 0 rows + 0 other turn-2; spared: 1 decided, 0 asked again")
    expect(out.stdout).toContain('\n  unread: veg-box-pauses.claude.crowd rep 0\n')
    expect(out.stdout).toContain('\n  differ: two-decisions.claude.crowd rep 0\n')
    expect(out.stdout).not.toContain('api-key-missing')
  })

  it('refuses a flow that is no climb flow', () => {
    const out = rings('--flow', climbFlow({ climb: false }))

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('no climb flow')
  })
})
