import { describe, expect, it } from 'vitest'
import { createCodexUpdate, INSTALL_MS, installerOf, type UpdateDeps, type UpdateEntry } from './codexUpdate.js'

const NPM_REAL = '/u/.nvm/versions/node/v24/lib/node_modules/@openai/codex/bin/codex.js'
const BREW_REAL = '/opt/homebrew/Caskroom/codex/0.175.0/codex'

/** A computer with one Codex, a stand-in installer and a record of its own. */
function setup(over: Partial<UpdateDeps> & { versions?: (string | null)[]; real?: string } = {}) {
  const versions = [...over.versions ?? ['codex-cli 0.175.0', 'codex-cli 0.180.0']]
  const lines: string[] = [], runs: { command: string; args: readonly string[]; env: Record<string, string> }[] = []
  let entries: UpdateEntry[] = []
  const clock = 1_000, ended: number[] = []
  const deps: UpdateDeps = {
    platform: 'darwin',
    program: async () => ({ path: '/u/bin/codex', real: over.real ?? NPM_REAL, key: '1:42' }),
    version: async () => versions.length > 1 ? versions.shift()! : versions[0],
    writable: async () => true,
    exists: async () => true,
    run: async (command, args, env, _ms, started) => {
      runs.push({ command, args, env })
      await started(4321, 'Wed Dec 24 09:00:00 2026')
      return 'done'
    },
    started: async () => null,
    end: async (pid) => { ended.push(pid) },
    read: async () => entries,
    write: async (next) => { entries = next.map((each) => ({ ...each })) },
    log: (line) => { lines.push(line) },
    now: () => clock,
    ...over,
  }
  const update = createCodexUpdate(deps)
  return { update, lines, runs, ended, entries: () => entries, write: deps.write }
}

describe('Codex is updated behind Skip, once for each program and version (#6109)', () => {
  it('updates an npm Codex after Skip, with the npm and node beside it and fixed arguments, and keeps nothing of a good one', async () => {
    const t = setup()
    await t.update.skipped()
    // Not the npm on the PATH, nor its own `#!/usr/bin/env node`: another node, or a prefix in ~/.npmrc, installs elsewhere.
    expect(t.runs).toEqual([{ command: '/u/.nvm/versions/node/v24/bin/node',
      args: ['/u/.nvm/versions/node/v24/lib/node_modules/npm/bin/npm-cli.js', 'install', '-g', '@openai/codex@latest'],
      env: { npm_config_prefix: '/u/.nvm/versions/node/v24' } }])
    expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 → 0.180.0 · worked'])
    expect(t.entries()).toEqual([])
  })

  it('updates nothing on Windows, nor a Codex installed another way or by Homebrew, nor one whose installer is not there', async () => {
    for (const over of [{ platform: 'win32' as const }, { real: '/u/.local/bin/codex' }, { real: BREW_REAL }, { exists: async () => false }]) {
      const t = setup(over)
      await t.update.skipped()
      expect(t.runs).toEqual([])
    }
  })

  it('runs no npm where the person can\'t write, and says so', async () => {
    const t = setup({ writable: async () => false })
    await t.update.skipped()
    expect(t.runs).toEqual([])
    expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 · not run · not writable'])
  })

  it('tries each program and version once: a failed one is kept, and the next Skip of it runs nothing', async () => {
    const t = setup({ versions: ['codex-cli 0.175.0'] })
    await t.update.skipped()
    expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 → 0.175.0 · failed · done'])
    expect(t.entries()).toEqual([{ key: '1:42', version: '0.175.0', path: '/u/bin/codex', real: NPM_REAL, state: 'failed', at: 1_000 }])
    await t.update.skipped()
    expect(t.runs).toHaveLength(1)
  })

  it('reads the version after a timed-out installer too, and says when it no longer answers', async () => {
    const t = setup({ versions: ['codex-cli 0.175.0', null], run: async (_c, _a, _e, ms) => { expect(ms).toBe(INSTALL_MS); return 'timeout' } })
    await t.update.skipped()
    expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 → none · failed · timeout', '[codex-update] put back · npm · 0.175.0 · failed'])
  })

  it('puts the version it had back once when the new one doesn\'t answer, with the same npm and bounds, and says both', async () => {
    const t = setup({ versions: ['codex-cli 0.175.0', null, 'codex-cli 0.175.0'] })
    await t.update.skipped()
    expect(t.runs.map(({ args }) => args.slice(1))).toEqual([['install', '-g', '@openai/codex@latest'], ['install', '-g', '@openai/codex@0.175.0']])
    expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 → none · failed · done', '[codex-update] put back · npm · 0.175.0 · worked'])
    expect(t.entries()).toEqual([{ key: '1:42', version: '0.175.0', path: '/u/bin/codex', real: NPM_REAL, state: 'failed', at: 1_000 }])
  })

  it('says when the version it had could not be put back either, and tries no more', async () => {
    const t = setup({ versions: ['codex-cli 0.175.0', null] })
    await t.update.skipped()
    expect(t.lines.at(-1)).toBe('[codex-update] put back · npm · 0.175.0 · failed')
    await t.update.skipped()
    expect(t.runs).toHaveLength(2)
  })

  it('updates one at a time: a Skip while one runs starts none beside it', async () => {
    let finish!: () => void, ran = 0
    const t = setup({ run: async (_c, _a, _e, _ms, started) => {
      ran++
      await started(1, 'x')
      await new Promise<void>((resolve) => { finish = resolve })
      return 'done'
    } })
    const first = t.update.skipped()
    for (let i = 0; i < 10 && !ran; i++) await new Promise((resolve) => { setImmediate(resolve) })
    await t.update.skipped()
    finish()
    await first
    expect(ran).toBe(1)
  })

  it('keeps a running installer while it runs, with its process and start time', async () => {
    let seen: UpdateEntry[] = []
    const t = setup({ run: async (_c, _a, _e, _ms, started) => { await started(4321, 'Wed Dec 24 09:00:00 2026'); seen = t.entries(); return 'done' } })
    await t.update.skipped()
    expect(seen).toEqual([{ key: '1:42', version: '0.175.0', path: '/u/bin/codex', real: NPM_REAL, state: 'running', at: 1_000, pid: 4321, pidStart: 'Wed Dec 24 09:00:00 2026' }])
  })

  describe('after a Harness restart in the middle', () => {
    const running: UpdateEntry = { key: '1:42', version: '0.175.0', path: '/u/bin/codex', real: NPM_REAL, state: 'running', at: 1_000, pid: 4321, pidStart: 'S' }

    it('one whose process is gone is ended by the version: newer is done, and no installer starts again', async () => {
      const t = setup({ versions: ['codex-cli 0.180.0'] })
      await t.write([running])
      await t.update.resumed()
      expect([t.entries(), t.runs]).toEqual([[], []])
      expect(t.lines).toEqual(['[codex-update] update · resumed · 0.175.0 → 0.180.0 · worked'])
    })

    it('one whose pid is another process now is not waited on', async () => {
      const t = setup({ versions: ['codex-cli 0.175.0'], started: async () => 'T' })
      await t.write([running])
      await t.update.resumed()
      expect(t.entries()).toEqual([{ key: '1:42', version: '0.175.0', path: '/u/bin/codex', real: NPM_REAL, state: 'failed', at: 1_000 }])
    })

    it('one still running is waited on until its time is up, and no second one starts beside it', async () => {
      let alive = true
      const t = setup({ versions: ['codex-cli 0.180.0'], started: async () => alive ? 'S' : null })
      await t.write([running])
      const resuming = t.update.resumed(0)
      await t.update.skipped()
      alive = false
      await resuming
      expect([t.runs, t.entries(), t.ended]).toEqual([[], [], []])
    })

    it('one still running past its time is ended with its group, as its own timer would have, and kept as failed', async () => {
      const t = setup({ versions: ['codex-cli 0.175.0'], started: async () => 'S', now: () => 1_000 + INSTALL_MS })
      await t.write([running])
      await t.update.resumed(0)
      expect(t.ended).toEqual([4321])
      expect(t.lines).toEqual(['[codex-update] update · resumed · 0.175.0 → 0.175.0 · failed · timeout'])
      expect(t.entries()).toEqual([{ key: '1:42', version: '0.175.0', path: '/u/bin/codex', real: NPM_REAL, state: 'failed', at: 1_000 + INSTALL_MS }])
    })
  })

  it('reads a damaged or missing record as none', async () => {
    const t = setup({ read: async () => { throw Object.assign(new Error('bad'), { code: 'EJSON' }) } })
    await t.update.skipped()
    expect(t.runs).toHaveLength(1)
  })

  it('keeps at most 64 entries, the oldest dropped first', async () => {
    const old = Array.from({ length: 64 }, (_, n): UpdateEntry => ({ key: `k${n}`, version: '0.1.0', path: '/p', real: '/p', state: 'failed', at: n }))
    const t = setup({ versions: ['codex-cli 0.175.0'] })
    await t.write(old)
    await t.update.skipped()
    expect(t.entries()).toHaveLength(64)
    expect(t.entries()[0].key).toBe('k1')
  })

  it('names the installer only by where the program lives', () => {
    expect(installerOf(NPM_REAL, 'linux')).toMatchObject({ kind: 'npm', command: '/u/.nvm/versions/node/v24/bin/node' })
    // Homebrew: Skip only, as an upgrade a signal ends leaves no Codex.
    expect(installerOf(BREW_REAL, 'darwin')).toBeNull()
    expect(installerOf('/home/linuxbrew/.linuxbrew/Cellar/codex/0.175.0/bin/codex', 'linux')).toBeNull()
    expect(installerOf(NPM_REAL, 'win32')).toBeNull()
    expect(installerOf('/opt/codex/codex', 'linux')).toBeNull()
  })
})
