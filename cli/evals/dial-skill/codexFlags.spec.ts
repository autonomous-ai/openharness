import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { flagFault, NO_CODEX, takeFlag, type CodexFlags } from './lib/codexFlags.js'
import type { Preload } from './testing/codexPreload.js'

// A pass that may start, on each side of the login: its own login, or a stub.
const LOGIN: CodexFlags = { auth: '/login/auth.json', stub: null, home: '/eval/home', execCap: 22, ignorePids: [], rerunFailed: false }
const STUB: CodexFlags = { ...LOGIN, auth: null, stub: 'http://127.0.0.1:4100' }
const PASS = { agents: ['codex'], conditions: ['clean', 'crowd'], skill: true, concurrency: 1, engine: 'codex', hooks: false, flowInRepo: false }
const CLAUDE = { ...PASS, agents: ['claude'], engine: undefined, concurrency: 4, flowInRepo: true }

/** The flags as the command line gives them. */
function flags(...argv: string[]): CodexFlags {
  const f = { ...NO_CODEX }
  for (let i = 0; i < argv.length; i++) expect(takeFlag(f, argv[i]!, () => argv[++i]!)).toBe(true)
  return f
}

describe('takeFlag', () => {
  it('takes each Codex flag', () => {
    expect(flags('--codex-auth', '/login/auth.json', '--codex-home', '/eval/home', '--codex-exec-cap', '22', '--rerun-failed'))
      .toEqual({ auth: '/login/auth.json', stub: null, home: '/eval/home', execCap: 22, ignorePids: [], rerunFailed: true })
    expect(flags('--codex-stub', 'http://127.0.0.1:4100').stub).toBe('http://127.0.0.1:4100')
  })

  it('repeats --codex-ignore-pid, and keeps none of it for the next pass', () => {
    expect(flags('--codex-ignore-pid', '71', '--codex-ignore-pid', '72').ignorePids).toEqual([71, 72])
    expect(flags().ignorePids).toEqual([])
    expect(() => takeFlag(NO_CODEX, '--codex-ignore-pid', () => '71')).toThrow()
  })

  it('asks for no value after --rerun-failed, which takes none', () => {
    const f = { ...NO_CODEX }
    expect(takeFlag(f, '--rerun-failed', () => { throw new Error('asked for a value') })).toBe(true)
    expect(f.rerunFailed).toBe(true)
  })

  it.each(['--flow', '--agents', '--codex', 'codex-auth', '--codex-auth=/login/auth.json', '--codex-homes'])('leaves %s to the runner', (flag) => {
    const f = { ...NO_CODEX }
    expect(takeFlag(f, flag, () => { throw new Error('asked for a value') })).toBe(false)
    expect(f).toEqual(NO_CODEX)
  })
})

describe('flagFault', () => {
  it('lets a whole pass start, with a login or on a stub', () => {
    expect(flagFault(LOGIN, PASS)).toBeNull()
    expect(flagFault(LOGIN, { ...PASS, flowInRepo: true })).toBeNull()
    expect(flagFault({ ...LOGIN, ignorePids: [71], rerunFailed: true }, PASS)).toBeNull()
    expect(flagFault(STUB, PASS)).toBeNull()
  })

  it.each([
    ['both', { auth: '/login/auth.json', stub: 'http://127.0.0.1:4100' }],
    ['neither', { auth: null, stub: null }],
    // An empty path is given, so it stands beside a stub as any other does.
    ['both, one empty', { auth: '', stub: 'http://127.0.0.1:4100' }],
  ])('takes exactly one of --codex-auth and --codex-stub: %s is a fault', (_, given) => {
    expect(flagFault({ ...LOGIN, ...given }, PASS)).toMatch(/exactly one of --codex-auth .* --codex-stub/)
  })

  it.each([null, ''])('needs --codex-home: %j is a fault', (home) => {
    expect(flagFault({ ...LOGIN, home }, PASS)).toMatch(/--codex-home/)
    expect(flagFault({ ...STUB, home }, PASS)).toMatch(/--codex-home/)
  })

  it('needs --codex-exec-cap', () => {
    expect(flagFault({ ...LOGIN, execCap: null }, PASS)).toMatch(/--codex-exec-cap/)
    expect(flagFault({ ...STUB, execCap: null }, PASS)).toMatch(/--codex-exec-cap/)
  })

  it.each(['0', '-1', '1.5', 'many', '', ' 22', '022', '1e3', '0x10', 'Infinity', '9007199254740993'])('takes a whole number above 0 as --codex-exec-cap, never %j', (cap) => {
    expect(flagFault({ ...LOGIN, execCap: flags('--codex-exec-cap', cap).execCap }, PASS)).toMatch(/--codex-exec-cap/)
  })

  it.each([0, -1, 1.5])('a cap of %d is a fault however it got there', (execCap) => {
    expect(flagFault({ ...LOGIN, execCap }, PASS)).toMatch(/--codex-exec-cap/)
  })

  it.each(['0', '-71', '7.1', 'app-server', '', '0x47'])('takes a pid as --codex-ignore-pid, never %j', (pid) => {
    expect(flagFault({ ...LOGIN, ignorePids: flags('--codex-ignore-pid', '71', '--codex-ignore-pid', pid).ignorePids }, PASS))
      .toMatch(/--codex-ignore-pid/)
  })

  it.each([2, 4])('needs --concurrency 1: %d is a fault', (concurrency) => {
    expect(flagFault(LOGIN, { ...PASS, concurrency })).toMatch(/--concurrency 1/)
    expect(flagFault(STUB, { ...PASS, concurrency })).toMatch(/--concurrency 1/)
  })

  it.each([
    'http://localhost:4100', 'https://127.0.0.1:4100', 'http://127.0.0.2:4100', 'http://example.invalid:4100', 'http://[::1]:4100',
    'http://127.0.0.1:4100/', 'http://127.0.0.1:4100/v1', 'http://127.0.0.1:4100?a', 'http://127.0.0.1:4100#a',
    'http://127.0.0.1:4100@example.invalid', 'http://me@127.0.0.1:4100', 'http://127.0.0.1.example.invalid:4100',
    'http://127.0.0.1', 'http://127.0.0.1:', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:04100',
    ' http://127.0.0.1:4100', 'http://127.0.0.1:4100\n', 'HTTP://127.0.0.1:4100', '127.0.0.1:4100', '',
  ])('takes a stub on http://127.0.0.1:<port> alone, never %j', (stub) => {
    expect(flagFault({ ...STUB, stub }, PASS)).toMatch(/--codex-stub takes http:\/\/127\.0\.0\.1:<port>/)
  })

  it.each(['http://127.0.0.1:1', 'http://127.0.0.1:65535'])('takes a stub on %s', (stub) => {
    expect(flagFault({ ...STUB, stub }, PASS)).toBeNull()
  })

  it.each([
    ['name-only', /name-only/, { conditions: ['name-only'] }],
    ['name-only beside another condition', /name-only/, { conditions: ['crowd', 'name-only'] }],
    ['--no-skill', /--no-skill/, { skill: false }],
    ['variant hooks', /hooks\.json/, { hooks: true }],
  ])('refuses %s', (_, said, given) => {
    expect(flagFault(LOGIN, { ...PASS, ...given })).toMatch(said)
    expect(flagFault(STUB, { ...PASS, ...given })).toMatch(said)
  })

  it('refuses a stub pass into a flow inside the repo', () => {
    expect(flagFault(STUB, { ...PASS, flowInRepo: true })).toMatch(/--codex-stub.*outside the repo/)
  })

  it.each([undefined, null, 'claude', 'Codex', true, [['codex']]])('codex in a flow whose engine is %j is a fault', (engine) => {
    expect(flagFault(LOGIN, { ...PASS, engine })).toMatch(/--agents codex needs/)
    expect(flagFault(STUB, { ...PASS, agents: ['claude', 'codex'], engine })).toMatch(/--agents codex needs/)
  })

  it.each([['claude'], ['oracle'], ['null'], ['always'], ['codex', 'claude'], ['oracle', 'codex'], ['codex', 'codex'], []])('a Codex flow takes --agents codex alone, never %j', (...agents) => {
    expect(flagFault(LOGIN, { ...PASS, agents })).toMatch(/takes --agents codex alone/)
    expect(flagFault(NO_CODEX, { ...PASS, agents })).toMatch(/takes --agents codex alone/)
  })

  it('asks a Claude pass for nothing of Codex', () => {
    expect(flagFault(NO_CODEX, CLAUDE)).toBeNull()
    expect(flagFault(NO_CODEX, { ...CLAUDE, agents: ['claude', 'oracle', 'null', 'always'], conditions: ['clean', 'name-only'], skill: false, hooks: true })).toBeNull()
  })

  it.each([
    ['--codex-auth', '/login/auth.json'], ['--codex-auth', ''], ['--codex-stub', 'http://127.0.0.1:4100'], ['--codex-home', '/eval/home'],
    ['--codex-exec-cap', '22'], ['--codex-exec-cap', 'many'], ['--codex-ignore-pid', '71'], ['--rerun-failed'],
  ])('a Claude pass takes no --codex-* flag and no --rerun-failed: %s %s', (...argv) => {
    expect(flagFault(flags(...argv), CLAUDE)).toContain(`${argv[0]} `)
    expect(flagFault(flags(...argv), { ...CLAUDE, agents: ['oracle'] })).toContain(`${argv[0]} `)
  })
})

describe('the seam a test may set', () => {
  const FAULT = 'the test seam is set: no pass with a login'
  const CLI = join(import.meta.dirname, '..', '..')
  const url = (...names: string[]): string => pathToFileURL(join(import.meta.dirname, ...names)).href
  const PRELOAD = url('testing', 'codexPreload.ts')
  const NONE = { stub: null, table: null, waitMs: null }
  const AT = { base: 'http://127.0.0.1:9', oauth: true }

  let dir: string
  const at = (...names: string[]): string => join(dir, ...names)

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'codex-flags-')))
    for (const name of ['log', 'log/pids', 'bin', 'person', 'runs', 'flow', 'profile']) mkdirSync(at(name))
    const preload: Preload = { stub: AT, waitMs: 7, log: at('log'), file: 'x' }
    writeFileSync(at('preload.json'), JSON.stringify(preload))
    writeFileSync(at('sets.mjs'), `import { setSeam } from ${JSON.stringify(PRELOAD)}\nsetSeam(${JSON.stringify({ stub: AT })})\n`)
    writeFileSync(at('asks.mts'), `
const [{ flagFault }, { seam }] = await Promise.all([import(${JSON.stringify(url('lib', 'codexFlags.ts'))}), import(${JSON.stringify(url('lib', 'codexSeam.ts'))})])
const asked = (f) => flagFault(f, ${JSON.stringify(PASS)})
console.log(JSON.stringify({ seam: { ...seam, table: seam.table && 'a list' }, login: asked(${JSON.stringify(LOGIN)}), stub: asked(${JSON.stringify(STUB)}) }))
`)
    // The runner looks for claude as it loads, and starts none here: this one says it was started.
    writeFileSync(at('bin', 'claude'), `#!/bin/sh\necho started >> '${at('started')}'\nexit 1\n`, { mode: 0o755 })
    writeFileSync(at('flow', '_state.json'), JSON.stringify({ engine: 'codex' }))
    writeFileSync(at('auth.json'), '{"dummy":"fake@example.invalid"}\n', { mode: 0o600 })
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  /** A process of the runner's kind, with these on its own command line and in NODE_OPTIONS. */
  function node(own: string[], options: string[], args: string[]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', ...own, ...args], {
      cwd: CLI, encoding: 'utf8', timeout: 20_000,
      env: {
        PATH: `${at('bin')}:/usr/bin:/bin`, HOME: at('person'), TMPDIR: at('runs'), CLAUDE_CONFIG_DIR: at('profile'), CODEX_PRELOAD: at('preload.json'),
        ...options.length > 0 ? { NODE_OPTIONS: ['--import', 'tsx', ...options].join(' ') } : {},
      },
    })
    return { status, stdout, stderr }
  }
  const asks = (own: string[], options: string[] = []): unknown => {
    const { stdout, stderr } = node(own, options, [at('asks.mts')])
    return stdout === '' ? stderr : JSON.parse(stdout)
  }

  it('is set by the preload on the command line of the process itself', () => {
    expect(asks(['--import', PRELOAD])).toEqual({ seam: { stub: AT, table: 'a list', waitMs: 7 }, login: null, stub: null })
  })

  it('is not set by the preload that came with the environment', () => {
    expect(asks([], ['--import', PRELOAD])).toEqual({ seam: NONE, login: null, stub: null })
    expect(asks([])).toEqual({ seam: NONE, login: null, stub: null })
  })

  it('refuses a pass with a login where it was set another way, and leaves a pass on a stub alone', () => {
    expect(asks([], ['--import', at('sets.mjs')])).toEqual({ seam: { ...NONE, stub: AT }, login: FAULT, stub: null })
  })

  it('the runner ends with 2 then, before anything is made or started', () => {
    const pass = ['--flow', at('flow'), '--variant', 'baseline', '--agents', 'codex', '--concurrency', '1', '--spend-cap-usd', '0.30', '--codex-exec-cap', '1',
      '--codex-home', at('no-home'), '--codex-auth', at('auth.json'), '--approve-harness']
    const { status, stderr } = node([], ['--import', at('sets.mjs')], [join(import.meta.dirname, 'run-eval.mjs'), ...pass])
    expect([status, stderr.split('\n')[0]]).toEqual([2, FAULT])
    expect([existsSync(at('started')), existsSync(at('flow', 'baseline')), readFileSync(at('flow', '_state.json'), 'utf8')]).toEqual([false, false, '{"engine":"codex"}'])
  }, 60_000)

  it("a test's layers stand in for this Mac's: a folder is there with what is in it", () => {
    const asked = ['/etc/codex', '/etc/codex/config.toml', '/etc/codex/requirements.toml', '/Library/Managed Preferences', '/Library/Managed Preferences/person',
      '/Library/Managed Preferences/person/com.openai.codex.plist']
    writeFileSync(at('looks.mts'), `
import { lstatSync } from 'node:fs'
console.log(JSON.stringify(${JSON.stringify(asked)}.filter((path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined)))
`)
    const preload: Preload = { stub: AT, waitMs: 7, log: at('log'), file: 'x', mac: { account: at('person'), here: at('runs'), layers: at('layers') } }
    const found = (layers: string[]): string[] => {
      writeFileSync(at('preload.json'), JSON.stringify(preload))
      writeFileSync(at('layers'), layers.map((layer) => `${layer}\n`).join(''))
      const { stdout, stderr } = node(['--import', PRELOAD], [], [at('looks.mts')])
      return stdout === '' ? [stderr] : JSON.parse(stdout)
    }
    expect(found([])).toEqual([])
    expect(found(['/etc/codex/config.toml'])).toEqual(asked.slice(0, 2))
    expect(found(['/etc/codex'])).toEqual(asked.slice(0, 1))
    expect(found([asked.at(-1)!])).toEqual(asked.slice(3))
    rmSync(at('layers'))
    const { stdout } = node(['--import', PRELOAD], [], [at('looks.mts')])
    expect(JSON.parse(stdout), 'no file of layers').toEqual([])
  })

  describe('whatever it holds', () => {
    beforeEach(() => { vi.resetModules() })
    const modules = async () => ({ ...await import('./lib/codexFlags.js'), ...await import('./testing/codexPreload.js') })

    it.each<[string, object]>([
      ['a stub', { stub: AT }], ['a list', { table: () => [] }], ['a wait', { waitMs: 0 }], ['what a probe is compared with', { stock: { instructions: '', tools: '' } }],
      ['nothing to compare a probe with', { stock: null }],
    ])('%s', async (_, what) => {
      const { flagFault: asked, setSeam } = await modules()
      expect(asked(LOGIN, PASS)).toBeNull()
      setSeam(what)
      expect(asked(LOGIN, PASS)).toBe(FAULT)
      expect(asked(STUB, PASS)).toBeNull()
      expect(asked(NO_CODEX, CLAUDE)).toBeNull()
    })

    it("only the preload's own name on the command line lets it through", async () => {
      const { flagFault: asked, setSeam } = await modules()
      setSeam({ stub: AT })
      const own = process.execArgv
      try {
        for (const args of [[], [`${PRELOAD}x`], [PRELOAD.replace('testing', 'other')], [`--import=${PRELOAD}/`], ['codexPreload.ts']]) {
          process.execArgv = [...own, ...args]
          expect(asked(LOGIN, PASS), args.join()).toBe(FAULT)
        }
        process.execArgv = [...own, '--import', PRELOAD]
        expect(asked(LOGIN, PASS)).toBeNull()
      } finally {
        process.execArgv = own
      }
    })
  })
})
