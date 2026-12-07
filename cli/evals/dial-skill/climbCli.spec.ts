/** `climb.mjs run`: what it refuses, and a stopped climb, each before any pass. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { holdRunLock, LOCK_FILE } from './lib/climbLedger.js'

const cliDir = join(import.meta.dirname, '..', '..')

let tmp: string
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'climb-cli-'))
})
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

/** A climb flow in the temp folder, its val flow inside it, as init lays them out. */
function climbFlow(o: { engine?: 'claude' | 'codex'; climb?: boolean; stopped?: { at: string; why: string }; resume_hours?: number } = {}): string {
  const flow = join(tmp, 'flow')
  const val = join(flow, 'val')
  mkdirSync(val, { recursive: true })
  const settings = o.resume_hours === undefined ? {} : { resume_hours: o.resume_hours }
  const climb = { val: relative(cliDir, val), seed: 'seed', ...settings, best: 'baseline', rounds: [], stopped: o.stopped ?? null, paused_until: null }
  writeFileSync(join(flow, '_state.json'), JSON.stringify({
    engine: o.engine ?? 'claude', train_ids: [], val_ids: [], test_ids: [], ...(o.climb === false ? {} : { climb }),
  }))
  writeFileSync(join(val, '_state.json'), JSON.stringify({ engine: o.engine ?? 'claude', train_ids: [], val_ids: [], test_ids: [], climb: {} }))
  return flow
}

// A home and a profile of its own and no claude on PATH: nothing here may reach a login.
function run(...args: string[]) {
  return runIn({ CLAUDE_CONFIG_DIR: join(tmp, 'profile') }, ...args)
}

function runIn(env: Record<string, string>, ...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'climb.mjs'), 'run', ...args], {
    cwd: cliDir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmpdir(), ...env },
  })
}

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

  it('refuses a resume_hours under 1 before anything runs', () => {
    const flow = climbFlow({ resume_hours: 0 })

    const out = run('--flow', flow)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('climb.resume_hours must be a number of hours, at least 1')
  })

  it('refuses, before it takes the lock, what the runner would refuse: no session profile, or Codex in a pane', () => {
    const release = holdRunLock(LOCK_FILE)
    try {
      const none = runIn({}, '--flow', climbFlow())

      expect(none.status).toBe(2)
      expect(none.stderr).toContain('CLAUDE_CONFIG_DIR must name the session profile')
      expect(none.stderr).not.toContain('another climb')

      const codex = ['--codex-home', join(tmp, 'codex-home'), '--codex-auth', join(tmp, 'auth.json')]
      const pane = runIn({ CLAUDE_CONFIG_DIR: join(tmp, 'profile'), TMUX_PANE: '%7' }, '--flow', climbFlow({ engine: 'codex' }), ...codex)

      expect(pane.status).toBe(2)
      expect(pane.stderr).toContain('not in a tmux or Harness pane')
      expect(pane.stderr).not.toContain('another climb')
    } finally {
      release()
    }
  })

  it('refuses while another climb holds the lock', () => {
    const flow = climbFlow({ stopped: { at: '2026-12-07T13:00:00.000Z', why: 'ten rounds' } })
    const release = holdRunLock(LOCK_FILE)
    try {
      const out = run('--flow', flow)

      expect(out.status).toBe(2)
      expect(out.stderr).toContain(`pid ${process.pid}`)
      expect(out.stdout).not.toContain('ten rounds')
    } finally {
      release()
    }
  })

  it("prints a stopped climb's reason and starts nothing", () => {
    const flow = climbFlow({ stopped: { at: '2026-12-07T13:00:00.000Z', why: 'ten rounds' } })
    const state = readFileSync(join(flow, '_state.json'), 'utf8')

    const out = run('--flow', flow)

    expect(out.status).toBe(0)
    expect(out.stdout).toContain('ten rounds')
    expect(readFileSync(join(flow, '_state.json'), 'utf8')).toBe(state)
    expect(readdirSync(flow).sort()).toEqual(['_state.json', 'val'])
    expect(existsSync(LOCK_FILE)).toBe(false)
  })
})
