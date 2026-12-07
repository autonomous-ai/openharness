/** `climb.mjs run`: what it refuses, and a stopped climb, each before any pass. It runs as a copy in a temp git repo,
 *  beside the kit's own lib and modules, so the lock and the ledger it takes are that repo's, never a real climb's. */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { climbFiles, holdRunLock } from './lib/climbLedger.js'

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

/** The temp repo's lock, the one its climb.mjs takes. */
const lockFile = () => climbFiles(kit).lock

/** A climb flow in the temp kit, its val flow inside it, as init lays them out. */
function climbFlow(o: { engine?: 'claude' | 'codex'; climb?: boolean; stopped?: { at: string; why: string }; resume_hours?: number } = {}): string {
  const flow = join(kit, 'flow')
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
  return spawnSync(process.execPath, ['--import', 'tsx', join(kit, 'climb.mjs'), 'run', ...args], {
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
    const release = holdRunLock(lockFile())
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
    const flow = climbFlow()
    const release = holdRunLock(lockFile())
    try {
      const holder = (JSON.parse(readFileSync(lockFile(), 'utf8')) as { pid: number }).pid

      const out = run('--flow', flow)

      expect(out.status).toBe(2)
      expect(out.stderr).toContain(`another climb or audit runs here (pid ${holder})`)
    } finally {
      release()
    }
  })

  it("prints a stopped climb's reason and starts nothing, though another climb holds the lock", () => {
    const flow = climbFlow({ stopped: { at: '2026-12-07T13:00:00.000Z', why: 'ten rounds' } })
    const state = readFileSync(join(flow, '_state.json'), 'utf8')
    const release = holdRunLock(lockFile())
    try {
      const out = run('--flow', flow)

      expect(out.status).toBe(0)
      expect(out.stdout).toContain('ten rounds')
      expect(readFileSync(join(flow, '_state.json'), 'utf8')).toBe(state)
      expect(readdirSync(flow).sort()).toEqual(['_state.json', 'val'])
    } finally {
      release()
    }
  })
})
