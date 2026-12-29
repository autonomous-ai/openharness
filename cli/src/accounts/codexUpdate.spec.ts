import { describe, expect, it } from 'vitest'
import { createCodexUpdate, INSTALL_MS, installerOf, TRY_AGAIN_MS, type UpdateDeps, type UpdateEntry } from './codexUpdate.js'

const NPM_REAL = '/u/.nvm/versions/node/v24/lib/node_modules/@openai/codex/bin/codex.js'
const BREW_REAL = '/opt/homebrew/Caskroom/codex/0.175.0/codex'

const P = '/u/.nvm/versions/node/v24', MODULES = `${P}/lib/node_modules`
const TARGET = `${MODULES}/@openai/codex`, STAGED = `${MODULES}/.harness-codex-update/lib/node_modules/@openai/codex`
const STAGING = `${MODULES}/.harness-codex-update`, ASIDE = `${MODULES}/@openai/.harness-codex-before-update`
const CLI = `${MODULES}/npm/bin/npm-cli.js`
/** Harness's own Node and its npm. */
const OWN = { node: '/h/runtime/node-v24.22.3/bin/node', cli: '/h/runtime/node-v24.22.3/lib/node_modules/npm/bin/npm-cli.js' }

/** A computer with one Codex, a stand-in npm, folders by what they answer to `--version`, and a record of its own.
 *  [staged]: what npm leaves in the staging folder; [answers]: what the package in place answers once swapped. */
function setup(over: Partial<UpdateDeps> & { staged?: string | null; answers?: (dirs: Map<string, string | null>) => string | null; real?: string; held?: boolean; gone?: readonly string[] } = {}) {
  const lines: string[] = [], runs: { command: string; args: readonly string[]; env: Record<string, string> }[] = [], steps: string[] = []
  const dirs = new Map<string, string | null>([[TARGET, 'codex-cli 0.175.0']])
  let entries: UpdateEntry[] = []
  const clock = 1_000, ended: number[] = []
  const under = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`)
  const deps: UpdateDeps = {
    platform: 'darwin',
    program: async () => ({ path: '/u/bin/codex', real: over.real ?? NPM_REAL, key: NPM_REAL }),
    // The bin link names the package's folder: the program answers as what is there now.
    version: async (path) => {
      const dir = path === '/u/bin/codex' ? TARGET : [...dirs.keys()].find((each) => under(path, each))
      if (dir === undefined || !dirs.has(dir)) return null
      return dir === TARGET && over.answers && steps.includes(`move ${STAGED} ${TARGET}`) ? over.answers(dirs) : dirs.get(dir) ?? null
    },
    writable: async () => true,
    exists: async (path) => !over.gone?.includes(path) && (path === `${P}/bin/node` || path === CLI || path === OWN.node || path === OWN.cli
      || [...dirs.keys()].some((dir) => under(dir, path))),
    runtime: async () => OWN,
    run: async (command, args, env, _ms, started) => {
      runs.push({ command, args, env })
      await started(4321, 'Wed Dec 24 09:00:00 2026')
      const staged = over.staged === undefined ? 'codex-cli 0.180.0' : over.staged
      if (staged !== null) dirs.set(STAGED, staged)
      return 'done'
    },
    started: async () => null,
    end: async (pid) => { ended.push(pid) },
    move: async (from, to) => {
      if (!dirs.has(from) || dirs.has(to)) throw Object.assign(new Error('rename'), { code: 'ENOENT' })
      dirs.set(to, dirs.get(from)!)
      dirs.delete(from)
      steps.push(`move ${from} ${to}`)
    },
    remove: async (path) => {
      for (const dir of [...dirs.keys()]) if (under(dir, path)) dirs.delete(dir)
      steps.push(`remove ${path}`)
    },
    hold: async () => {
      if (over.held) return null
      steps.push('hold')
      return async () => { steps.push('release') }
    },
    read: async () => entries,
    write: async (next) => { entries = next.map((each) => ({ ...each })) },
    log: (line) => { lines.push(line) },
    now: () => clock,
    ...over,
  }
  const update = createCodexUpdate(deps)
  return { update, lines, runs, ended, steps, dirs, entries: () => entries, write: deps.write }
}

describe('Codex is updated behind Skip, at most once a day for each program (#6109)', () => {
  const FAILED: UpdateEntry = { key: NPM_REAL, version: '0.175.0', path: '/u/bin/codex', real: NPM_REAL, state: 'failed', at: 1_000 }

  it('installs into its staging folder by the npm and node beside it, then swaps the package in by two renames', async () => {
    const t = setup()
    await t.update.skipped()
    // Not the npm on the PATH, nor its own `#!/usr/bin/env node`: another node, or a prefix in ~/.npmrc, installs elsewhere.
    // The prefix as an argument: npm reads its variables in any case, and the person's NPM_CONFIG_PREFIX could win.
    expect(t.runs).toEqual([{ command: `${P}/bin/node`, args: [CLI, 'install', '-g', `--prefix=${STAGING}`, '@openai/codex@latest'],
      env: { npm_config_fund: 'false', npm_config_audit: 'false', npm_config_update_notifier: 'false' } }])
    expect(t.steps).toEqual(['hold', `move ${TARGET} ${ASIDE}`, `move ${STAGED} ${TARGET}`, `remove ${ASIDE}`, 'release'])
    expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 → 0.180.0 · worked'])
    expect([[...t.dirs], t.entries()]).toEqual([[[TARGET, 'codex-cli 0.180.0']], []])
  })

  it('updates a Codex with no node and npm beside it, as Harness puts one in ~/.local, by Harness\'s own: both of them, never one of each', async () => {
    // Gone from beside it: both, its npm (its node alone is there), its node (its npm alone is there).
    for (const gone of [[`${P}/bin/node`, CLI], [CLI], [`${P}/bin/node`]]) {
      const t = setup({ gone })
      await t.update.skipped()
      expect(t.runs).toEqual([{ command: OWN.node, args: [OWN.cli, 'install', '-g', `--prefix=${STAGING}`, '@openai/codex@latest'],
        env: { npm_config_fund: 'false', npm_config_audit: 'false', npm_config_update_notifier: 'false' } }])
      expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 → 0.180.0 · worked'])
    }
  })

  it('says once a start why a Codex is left out, by a reason and no path', async () => {
    const cases = [
      [{ real: '/u/.local/bin/codex' }, 'not installed with npm'],
      [{ real: BREW_REAL }, 'not installed with npm'],
      // Neither beside it nor Harness's own: no npm for it.
      [{ gone: [`${P}/bin/node`, OWN.cli] }, 'no node and npm to run'],
      [{ gone: [CLI], runtime: async () => null }, 'no node and npm to run'],
      [{ version: async () => null }, 'its version not read'],
    ] as const
    for (const [over, why] of cases) {
      const t = setup(over as Partial<UpdateDeps>)
      await t.update.skipped()
      await t.update.skipped()
      expect([t.runs, t.lines]).toEqual([[], [`[codex-update] update · left out · ${why}`]])
    }
  })

  it('updates nothing on Windows, nor a Codex installed another way or by Homebrew, nor one whose npm is not there', async () => {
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

  it('never moves a staged program that doesn\'t answer, or is no newer: the old one stays, and it is not tried again that day', async () => {
    for (const staged of [null, 'codex-cli 0.175.0']) {
      const t = setup({ staged })
      await t.update.skipped()
      expect(t.lines).toEqual([`[codex-update] update · npm · 0.175.0 → ${staged ? '0.175.0' : 'none'} · failed · done`])
      expect([t.steps.filter((step) => step.startsWith('move')), t.dirs.get(TARGET), t.entries()]).toEqual([[], 'codex-cli 0.175.0', [FAILED]])
      await t.update.skipped()
      expect(t.runs).toHaveLength(1)
    }
  })

  it('tries a program again a day after a failed try at the earliest, and once a day at most, whatever version it has by then', async () => {
    let clock = 1_000
    const t = setup({ staged: null, now: () => clock })
    await t.update.skipped()
    clock += TRY_AGAIN_MS - 1
    await t.update.skipped()
    // The person updated it by hand meanwhile: still the same program.
    t.dirs.set(TARGET, 'codex-cli 0.176.0')
    await t.update.skipped()
    expect(t.runs).toHaveLength(1)
    clock += 1
    await t.update.skipped()
    expect(t.runs).toHaveLength(2)
    expect(t.entries()).toEqual([FAILED, { ...FAILED, version: '0.176.0', at: 1_000 + TRY_AGAIN_MS }])
    await t.update.skipped()
    expect(t.runs).toHaveLength(2)
  })

  it('takes a failed try from a clock set far back, or far forward, for no wait at all', async () => {
    for (const at of [1_000 + 30 * TRY_AGAIN_MS, 1_000 - 30 * TRY_AGAIN_MS]) {
      const t = setup({ staged: null })
      await t.write([{ ...FAILED, at }])
      await t.update.skipped()
      expect(t.runs).toHaveLength(1)
    }
  })

  it('leaves the old one in place when the installer ends at its time', async () => {
    const t = setup({ run: async (_c, _a, _e, ms) => { expect(ms).toBe(INSTALL_MS); return 'timeout' } })
    await t.update.skipped()
    expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 → none · failed · timeout'])
    expect([...t.dirs]).toEqual([[TARGET, 'codex-cli 0.175.0']])
  })

  it('never swaps in what an installer that failed or ended at its time left, though its program answers', async () => {
    for (const how of ['failed', 'timeout'] as const) {
      const t = setup({ run: async (_c, _a, _e, _ms, started) => {
        await started(4321, 'Wed Dec 24 09:00:00 2026')
        t.dirs.set(STAGED, 'codex-cli 0.180.0')
        return how
      } })
      await t.update.skipped()
      expect(t.lines).toEqual([`[codex-update] update · npm · 0.175.0 → none · failed · ${how}`])
      expect([t.steps.filter((step) => step.startsWith('move')), [...t.dirs], t.entries()]).toEqual([[], [[TARGET, 'codex-cli 0.175.0']], [FAILED]])
    }
  })

  it('moves nothing when the person installed another Codex while ours ran', async () => {
    const t = setup({ run: async (_c, _a, _e, _ms, started) => {
      await started(4321, 'Wed Dec 24 09:00:00 2026')
      t.dirs.set(STAGED, 'codex-cli 0.180.0')
      t.dirs.set(TARGET, 'codex-cli 0.178.0')
      return 'done'
    } })
    await t.update.skipped()
    expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 → 0.180.0 · failed · changed'])
    expect([t.steps.filter((step) => step.startsWith('move')), t.dirs.get(TARGET), t.dirs.has(STAGING)]).toEqual([[], 'codex-cli 0.178.0', false])
  })

  it('records a swap that threw as failed, not as still running: the next Skip is not held up by it', async () => {
    const t = setup({ hold: async () => { throw Object.assign(new Error('spawn'), { code: 'EAGAIN' }) } })
    await t.update.skipped()
    expect(t.lines).toEqual(['[codex-update] update · not run · EAGAIN'])
    expect([[...t.dirs], t.entries()]).toEqual([[[TARGET, 'codex-cli 0.175.0']], [FAILED]])
  })

  it('swaps the old one back when the new one doesn\'t answer by the program\'s own path', async () => {
    const t = setup({ answers: () => null })
    await t.update.skipped()
    expect(t.steps).toEqual(['hold', `move ${TARGET} ${ASIDE}`, `move ${STAGED} ${TARGET}`, `move ${TARGET} ${STAGED}`,
      `move ${ASIDE} ${TARGET}`, `remove ${STAGED}`, 'release'])
    expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 → 0.180.0 · failed · swapped back'])
    expect([[...t.dirs], t.entries()]).toEqual([[[TARGET, 'codex-cli 0.175.0']], [FAILED]])
  })

  it('moves nothing while a download holds Codex launches', async () => {
    const t = setup({ held: true })
    await t.update.skipped()
    expect(t.lines).toEqual(['[codex-update] update · npm · 0.175.0 → 0.180.0 · failed · held'])
    expect([...t.dirs]).toEqual([[TARGET, 'codex-cli 0.175.0']])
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
    expect(seen).toEqual([{ ...FAILED, state: 'running', pid: 4321, pidStart: 'Wed Dec 24 09:00:00 2026' }])
  })

  describe('after a Harness restart in the middle', () => {
    const running: UpdateEntry = { ...FAILED, state: 'running', pid: 4321, pidStart: 'S' }

    it('one whose process is gone, or whose pid is another process now, is dropped with its staging folder: the next Skip tries again', async () => {
      for (const started of [async () => null, async () => 'T']) {
        const t = setup({ started })
        t.dirs.set(STAGED, 'codex-cli 0.180.0')
        await t.write([running])
        await t.update.resumed()
        expect(t.lines).toEqual(['[codex-update] update · resumed · 0.175.0 · stopped · restarted', '[codex-update] leftovers · staging removed'])
        expect([[...t.dirs], t.entries(), t.runs, t.ended]).toEqual([[[TARGET, 'codex-cli 0.175.0']], [], [], []])
        await t.update.skipped()
        expect(t.runs).toHaveLength(1)
      }
    })

    it('one still running is waited on until it ends, and no second one starts beside it', async () => {
      let alive = true
      const t = setup({ started: async () => alive ? 'S' : null })
      await t.write([running])
      const resuming = t.update.resumed(0)
      await t.update.skipped()
      alive = false
      await resuming
      expect([t.runs, t.entries(), t.ended]).toEqual([[], [], []])
    })

    it('one whose start can\'t be read is waited on as still running, then kept: never ended by a pid not known as its', async () => {
      let read = 0
      const t = setup({ started: async () => { read++; return undefined }, now: () => 1_000 + (read > 2 ? INSTALL_MS : 0) })
      t.dirs.set(STAGED, 'codex-cli 0.180.0')
      await t.write([running])
      await t.update.resumed(0)
      expect([t.ended, t.lines, t.entries(), t.dirs.has(STAGED)]).toEqual([[], ['[codex-update] update · resumed · 0.175.0 · not known'], [running], true])
    })

    it('never ends a group by a pid that is no whole number above 1', async () => {
      for (const pid of [1, 0, -4321, 4321.5]) {
        const t = setup({ started: async () => 'S', now: () => 1_000 + INSTALL_MS })
        await t.write([{ ...running, pid }])
        await t.update.resumed(0)
        expect([t.ended, t.lines]).toEqual([[], ['[codex-update] update · resumed · 0.175.0 · stopped · restarted']])
      }
    })

    it('one still running past its time is ended with its group, as its own timer would have', async () => {
      const t = setup({ started: async () => 'S', now: () => 1_000 + INSTALL_MS })
      await t.write([running])
      await t.update.resumed(0)
      expect(t.ended).toEqual([4321])
      expect(t.lines).toEqual(['[codex-update] update · resumed · 0.175.0 · stopped · timeout'])
    })

    it('a kill between the renames: the package aside goes back where none is, held as a download is', async () => {
      const t = setup()
      t.dirs.delete(TARGET)
      t.dirs.set(ASIDE, 'codex-cli 0.175.0')
      await t.update.resumed()
      expect(t.steps).toEqual(['hold', `move ${ASIDE} ${TARGET}`, 'release'])
      expect(t.lines).toEqual(['[codex-update] leftovers · put back'])
    })

    it('a kill after them: the old one goes once the new one answers, else the old one goes back', async () => {
      const t = setup()
      t.dirs.set(TARGET, 'codex-cli 0.180.0')
      t.dirs.set(ASIDE, 'codex-cli 0.175.0')
      await t.update.resumed()
      expect([[...t.dirs], t.lines]).toEqual([[[TARGET, 'codex-cli 0.180.0']], ['[codex-update] leftovers · old one removed']])
      const u = setup()
      u.dirs.set(TARGET, null)
      u.dirs.set(ASIDE, 'codex-cli 0.175.0')
      await u.update.resumed()
      expect([[...u.dirs], u.lines]).toEqual([[[TARGET, 'codex-cli 0.175.0']], ['[codex-update] leftovers · put back']])
    })

    it('puts the package aside back once the hold that stands is gone: the killed swap\'s own, which outlives it', async () => {
      let standing = 3
      const t = setup({ hold: async () => standing-- > 0 ? null : async () => {} })
      t.dirs.delete(TARGET)
      t.dirs.set(ASIDE, 'codex-cli 0.175.0')
      t.dirs.set(STAGING, null)
      await t.update.resumed(1)
      expect([[...t.dirs], t.lines]).toEqual([[[TARGET, 'codex-cli 0.175.0']], ['[codex-update] leftovers · put back · staging removed']])
    })

    it('leaves the set-aside package while a download holds launches past an installer\'s time, and says so', async () => {
      let clock = 0
      const t = setup({ held: true, now: () => clock += 60_000 })
      t.dirs.delete(TARGET)
      t.dirs.set(ASIDE, 'codex-cli 0.175.0')
      await t.update.resumed(1)
      expect([[...t.dirs], t.lines]).toEqual([[[ASIDE, 'codex-cli 0.175.0']], ['[codex-update] leftovers · held · left for the next start']])
    })
  })

  it('reads a damaged or missing record as none', async () => {
    const t = setup({ read: async () => { throw Object.assign(new Error('bad'), { code: 'EJSON' }) } })
    await t.update.skipped()
    expect(t.runs).toHaveLength(1)
  })

  it('keeps at most 64 entries, the oldest dropped first', async () => {
    const old = Array.from({ length: 64 }, (_, n): UpdateEntry => ({ key: `k${n}`, version: '0.1.0', path: '/p', real: '/p', state: 'failed', at: n }))
    const t = setup({ staged: null })
    await t.write(old)
    await t.update.skipped()
    expect(t.entries()).toHaveLength(64)
    expect(t.entries()[0].key).toBe('k1')
  })

  it('names the installer and its two folders only by where the program lives', () => {
    expect(installerOf(NPM_REAL, 'linux')).toMatchObject({ kind: 'npm', command: `${P}/bin/node`, target: TARGET, staging: STAGING, aside: ASIDE,
      stagedProgram: `${STAGED}/bin/codex.js`, folders: [MODULES, `${MODULES}/@openai`] })
    // Homebrew: Skip only, as an upgrade a signal ends leaves no Codex.
    expect(installerOf(BREW_REAL, 'darwin')).toBeNull()
    expect(installerOf('/home/linuxbrew/.linuxbrew/Cellar/codex/0.175.0/bin/codex', 'linux')).toBeNull()
    expect(installerOf(NPM_REAL, 'win32')).toBeNull()
    expect(installerOf('/opt/codex/codex', 'linux')).toBeNull()
  })
})
